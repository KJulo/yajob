#!/bin/sh
set -eu

image=${1:-yajob:ci}
name=${2:-yajob-ci}
auth_name="${name}-auth"
restore_volume="${name}-restore"
backup=$(mktemp)

cleanup() {
  status=$?
  if [ "${names_checked:-}" = yes ]; then
    if [ "$status" -ne 0 ]; then
      if docker inspect "$name" >/dev/null 2>&1; then docker logs "$name" >&2 || true; fi
      if docker inspect "$auth_name" >/dev/null 2>&1; then docker logs "$auth_name" >&2 || true; fi
    fi
    docker rm -fv "$name" "$auth_name" "${name}-restore" >/dev/null 2>&1 || true
    docker volume rm "$restore_volume" >/dev/null 2>&1 || true
  fi
  rm -f "$backup"
}
trap cleanup EXIT
if [ -n "$(docker ps -aq --filter "name=^/${name}$")" ] || [ -n "$(docker ps -aq --filter "name=^/${auth_name}$")" ] || [ -n "$(docker ps -aq --filter "name=^/${name}-restore$")" ]; then
  echo "A smoke test container name already exists" >&2
  exit 1
fi

names_checked=yes

wait_for_health() {
  container=$1
  for _ in $(seq 1 60); do
    if timeout 5s docker exec "$container" node -e "fetch('http://127.0.0.1:3001/api/v1/health', { signal: AbortSignal.timeout(2000) }).then(r => { if (!r.ok) process.exit(1) }).catch(() => process.exit(1))" >/dev/null 2>&1; then
      return 0
    fi
    if [ "$(docker inspect -f '{{.State.Running}}' "$container")" != true ]; then
      docker logs "$container"
      return 1
    fi
    sleep 1
  done
  docker logs "$container"
  return 1
}

container_id=$(docker run -d --name "$name" --network none "$image")
wait_for_health "$name"

timeout 30s docker exec "$name" backup > "$backup"
docker volume create "$restore_volume" >/dev/null
timeout 30s docker run --rm -i --name "${name}-restore" --network none -v "${restore_volume}:/data" "$image" restore < "$backup"
status=0
timeout 30s docker run --rm -i --name "${name}-restore" --network none -v "${restore_volume}:/data" "$image" restore < /dev/null || status=$?
if [ "$status" -ne 1 ]; then
  echo "Expected empty restore to exit 1, got $status" >&2
  exit 1
fi
timeout 30s docker run --rm --name "${name}-restore" --network none -v "${restore_volume}:/data" "$image" node --disable-warning=ExperimentalWarning -e "const { readdirSync } = require('node:fs'); const { DatabaseSync } = require('node:sqlite'); const files = readdirSync('/data'); if (files.length !== 1 || files[0] !== 'yajob.db') process.exit(1); const db = new DatabaseSync('/data/yajob.db', { readOnly: true }); if (db.prepare(\"SELECT count(*) AS count FROM sqlite_master WHERE type = 'table' AND name IN ('Application', 'SearchProfile')\").get().count !== 2) process.exit(1)"

auth_user="smoke-user"
auth_pass="smoke-secret-pass-yaj35"
auth_id=$(docker run -d --name "$auth_name" --network none \
  -e "AUTH_USERNAME=${auth_user}" \
  -e "AUTH_PASSWORD=${auth_pass}" \
  "$image")
wait_for_health "$auth_name"

timeout 15s docker exec "$auth_name" node -e "
(async () => {
  const health = await fetch('http://127.0.0.1:3001/api/v1/health', { signal: AbortSignal.timeout(2000) });
  if (health.status !== 200) throw new Error('Expected health 200, got ' + health.status);

  const unauth = await fetch('http://127.0.0.1:3001/api/v1/applications', { signal: AbortSignal.timeout(2000) });
  if (unauth.status !== 401) throw new Error('Expected unauthenticated applications 401, got ' + unauth.status);

  const token = Buffer.from(process.env.AUTH_USERNAME + ':' + process.env.AUTH_PASSWORD, 'utf8').toString('base64');
  const auth = await fetch('http://127.0.0.1:3001/api/v1/applications', {
    headers: { authorization: 'Basic ' + token },
    signal: AbortSignal.timeout(2000),
  });
  if (auth.status !== 200) throw new Error('Expected authenticated applications 200, got ' + auth.status);
})().catch((err) => { console.error(err); process.exit(1); });
"

auth_logs=$(docker logs "$auth_name" 2>&1)
if [ -z "$auth_logs" ]; then
  echo "Expected non-empty logs from $auth_name" >&2
  exit 1
fi
auth_b64=$(printf '%s:%s' "$auth_user" "$auth_pass" | base64 | tr -d '\n')
case "$auth_logs" in
  *"$auth_pass"*|*"$auth_b64"*)
    echo "Container logs leaked credentials" >&2
    exit 1
    ;;
esac
