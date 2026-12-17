#!/bin/sh
set -eu

image=${1:-yajob:ci}
name=${2:-yajob-ci}
restore_volume="${name}-restore"
backup=$(mktemp)

cleanup() {
  docker rm -fv "$name" "${name}-restore" >/dev/null 2>&1 || true
  docker volume rm "$restore_volume" >/dev/null 2>&1 || true
  rm -f "$backup"
}
trap cleanup EXIT

docker run -d --name "$name" --network none "$image"
for _ in $(seq 1 60); do
  if timeout 5s docker exec "$name" node -e "fetch('http://127.0.0.1:3001/api/v1/health', { signal: AbortSignal.timeout(2000) }).then(r => { if (!r.ok) process.exit(1) }).catch(() => process.exit(1))" >/dev/null 2>&1; then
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
    exit 0
  fi
  if [ "$(docker inspect -f '{{.State.Running}}' "$name")" != true ]; then
    docker logs "$name"
    exit 1
  fi
  sleep 1
done

docker logs "$name"
exit 1
