# Self-hosting YaJob

This guide walks through running YaJob with Docker Compose, from a fresh clone to scraping real job
offers, configuring authentication, backing up your SQLite database, and upgrading safely.

## 1. Requirements

- **Docker Engine** with **Docker Compose 2.24 or later** (earlier versions do not support
  `env_file.required`). Check with `docker compose version`.
- **Disk space:** the final runtime image is about **630 MB**, and the multi-stage build uses about
  **2.5 GB** of build layers. Plan for **3–4 GB** of free disk space for the first build. The
  SQLite database itself stays small (a few megabytes for thousands of offers).
- **No Node.js or pnpm is needed** on the host machine. Everything builds and runs inside Docker.
- **First build:** `docker compose up -d --wait` builds the image locally from source (downloading
  `node:24-slim` and installing dependencies). Expect roughly 1–2 minutes on the first build; later
  starts reuse the cached image and finish in seconds.

## 2. First steps

You can go from a clean clone to stored job offers in under 5 minutes.

```sh
git clone https://github.com/KJulo/yajob.git
cd yajob
docker compose up -d --wait
```

Verify that the API is running:

```sh
curl http://127.0.0.1:3001/api/v1/health
```

Create a search profile, run a scrape against GetOnBrd, and list the matching offers:

```sh
docker compose exec api yajob profile add Frontend \
  --include "Frontend Developer,React" \
  --exclude Internship \
  --location Chile \
  --work-mode remote,hybrid

docker compose exec api yajob scrape --profile Frontend --source getonbrd
docker compose exec api yajob list
```

A few things to keep in mind about the container and its data:

- **Migrations run on startup.** On a new volume, or after rebuilding the image, always run
  `docker compose up -d --wait` first so the API finishes applying database migrations before you
  run `yajob` commands.
- **Data volume.** Compose creates a named volume `<project>_yajob-data` (for example
  `yajob_yajob-data`) and stores the SQLite database at `/data/yajob.db`.
- **Running without Compose (`docker run`).** Without `-v`, `docker run` creates an anonymous volume
  that `--rm` deletes. Pass a named volume, bind to loopback, and pass `-e PUBLISH_ADDRESS=127.0.0.1`
  (without it, the API logs an exposure warning because it listens on `0.0.0.0` inside the container
  and cannot see how Docker publishes the port; `docker run -p 3001:3001` publishes on every
  interface):

  ```sh
  docker run -d --init -p 127.0.0.1:3001:3001 -e PUBLISH_ADDRESS=127.0.0.1 -v yajob-data:/data <image>
  ```

## 3. Configuration

By default YaJob needs no configuration and binds only to `127.0.0.1:3001`.

To customize settings, create a `.env` file in the **repository root** (next to
`docker-compose.yml`). `PUBLISH_ADDRESS` and `PUBLISH_PORT` can also be passed from your shell or
via `docker compose --env-file`. Credentials (`AUTH_USERNAME` and `AUTH_PASSWORD`) and all other
variables are read only from the root `.env` file: if credentials are set only in your shell or
only in another `--env-file`, the API refuses to start instead of running without authentication.
With credentials in `.env`, passing another `--env-file` (for example to override `PUBLISH_PORT`)
keeps authentication enabled.

> [!IMPORTANT]
> Always wrap credentials in **single quotes** in `.env`, for example:
>
> ```dotenv
> AUTH_PASSWORD='your-generated-password'
> ```
>
> Docker Compose expands `$` in unquoted values (for example, an unquoted `pa$$w$HOME` arrives
> modified inside the container), and an unquoted `#` starts a comment and cuts the value. Single
> quotes pass the value through literally. Note also that `AUTH_USERNAME` and `AUTH_PASSWORD` are
> used verbatim without trimming whitespace.

Apply any `.env` change by recreating the container:

```sh
docker compose up -d --wait
```

### Environment variables

Variables marked **Pinned by Compose** are set explicitly in `docker-compose.yml` so copying
`apps/api/.env.example` to the root `.env` cannot accidentally move the database out of `/data` or
break the container health check.

| Variable                | Default               | Meaning                                                                                                                                                                                                                                                            |
| ----------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `PUBLISH_ADDRESS`       | `127.0.0.1`           | Host IP address Compose publishes the API port on (IPv4, or IPv6 with or without brackets, e.g. `[::1]`). Also passed into the API so it knows whether it is exposed beyond loopback. A Compose override that changes `ports` must set `PUBLISH_ADDRESS` to match. |
| `PUBLISH_PORT`          | `3001`                | Host TCP port Compose maps to container port `3001` (Compose only).                                                                                                                                                                                                |
| `AUTH_USERNAME`         | unset                 | HTTP Basic auth username. Must be set together with `AUTH_PASSWORD`. Cannot be empty, whitespace-only, contain `:`, or contain control characters.                                                                                                                 |
| `AUTH_PASSWORD`         | unset                 | HTTP Basic auth password. Must be set together with `AUTH_USERNAME`. Cannot be empty, whitespace-only, or contain control characters.                                                                                                                              |
| `ALLOWED_HOSTS`         | unset                 | Comma-separated extra trusted `Host` names or IP addresses (without ports). Required when reaching the API via a LAN hostname, LAN IP, or reverse proxy domain.                                                                                                    |
| `ALLOWED_ORIGINS`       | unset                 | Comma-separated extra trusted full origins (`http://...` or `https://...`). Does not enable CORS.                                                                                                                                                                  |
| `LOG_LEVEL`             | `info`                | Minimum log level: `fatal`, `error`, `warn`, `info`, `debug`, `trace`, `silent`.                                                                                                                                                                                   |
| `FOLLOW_UP_DAYS`        | `7`                   | Days after application activity before a follow-up reminder is due (`1`–`365`).                                                                                                                                                                                    |
| `ENABLED_JOB_SOURCES`   | unset                 | Comma-separated job sources to enable (e.g. `getonbrd,linkedin`). Unset enables all non-restricted sources.                                                                                                                                                        |
| `LINKEDIN_MAX_PAGES`    | `10`                  | Maximum LinkedIn listing pages per scrape (`1`–`100`).                                                                                                                                                                                                             |
| `LINKEDIN_FETCH_DETAIL` | `false`               | Fetch full LinkedIn posting details (`true` or `false`; each detail fetch takes ≥ 30 s).                                                                                                                                                                           |
| `HTTP_*`                | see example           | Outbound HTTP client pacing, timeouts, retries, and per-source overrides. See [`apps/api/.env.example`](../apps/api/.env.example).                                                                                                                                 |
| `NODE_ENV`              | `production`          | **Pinned by Compose.** Selects JSON logs in production.                                                                                                                                                                                                            |
| `HOST`                  | `0.0.0.0`             | **Pinned by Compose.** Listen interface inside the container.                                                                                                                                                                                                      |
| `PORT`                  | `3001`                | **Pinned by Compose.** Internal container port (change `PUBLISH_PORT` to change the host port).                                                                                                                                                                    |
| `DATABASE_URL`          | `file:/data/yajob.db` | **Pinned by Compose.** Keeps SQLite inside the persistent `/data` volume.                                                                                                                                                                                          |

`AUTH_EXPECTED` is internal to `docker-compose.yml`; do not set it.

Authentication only applies to the HTTP API; the `yajob` CLI runs in-process inside the container
and is unaffected by `AUTH_USERNAME` and `AUTH_PASSWORD` (though it still validates them at
startup).

## 4. Exposing it beyond this machine

Out of the box, YaJob listens only on `127.0.0.1`. If you publish it on a non-loopback address
without setting `AUTH_USERNAME` and `AUTH_PASSWORD`, the API logs a startup warning explaining that
anyone who can reach the port can read and modify your data (the `Host` allowlist does not stop an
attacker on the network, because any client can send `Host: localhost`).

### Generating a strong password

YaJob does **not** rate-limit login attempts, so use a long, random password:

```sh
openssl rand -base64 32
```

### Protecting credentials in transit (TLS or VPN)

HTTP Basic authentication sends `username:password` encoded in Base64, which is **not encryption**.
Without TLS, credentials travel in clear text across the network. Always put YaJob behind a **TLS
reverse proxy** or reach it only over an encrypted **VPN** (such as Tailscale or WireGuard).

### Recommended setup: TLS reverse proxy on loopback (Caddy)

Keeping YaJob bound to `127.0.0.1` while a reverse proxy on the same host terminates HTTPS is the
cleanest setup.

> [!WARNING]
> When a reverse proxy runs on the same machine and connects to `127.0.0.1:3001`, YaJob only sees
> `PUBLISH_ADDRESS=127.0.0.1` and **cannot detect that a proxy is exposing it**, so it will not log
> the unauthenticated exposure warning. Always configure `AUTH_USERNAME` and `AUTH_PASSWORD` before
> pointing a reverse proxy at YaJob.

1. Create `.env` in the repository root:

   ```dotenv
   ALLOWED_HOSTS=yajob.example.com
   AUTH_USERNAME=yajob
   AUTH_PASSWORD='<paste output of openssl rand -base64 32>'
   ```

2. Apply the configuration:

   ```sh
   docker compose up -d --wait
   ```

3. Point Caddy at the loopback port (`Caddyfile`):

   ```caddyfile
   yajob.example.com {
     reverse_proxy 127.0.0.1:3001
   }
   ```

   Caddy preserves the incoming `Host` header by default, which matches `ALLOWED_HOSTS`.

### Direct exposure on a LAN or VPN interface

If you publish the port directly on a VPN or LAN IP (instead of through a local proxy), set
`PUBLISH_ADDRESS` to that specific interface address alongside `ALLOWED_HOSTS` and credentials in
`.env` (`0.0.0.0` publishes on every interface, including a public one):

```dotenv
PUBLISH_ADDRESS=192.168.1.20
ALLOWED_HOSTS=192.168.1.20,yajob.local
AUTH_USERNAME=yajob
AUTH_PASSWORD='<paste output of openssl rand -base64 32>'
```

Then apply with `docker compose up -d --wait`. When publishing on a specific address such as
`192.168.1.20`, check health and call the API on that address (for example
`http://192.168.1.20:3001/api/v1/health`), not `127.0.0.1`.

### Verifying authentication with `curl`

Only `GET` and `HEAD` requests to `/api/v1/health` and `/api/v1/openapi.json` remain public; every
other path under `/api/v1` (including other spellings, methods, and unknown paths) fails closed with
`401 Unauthorized`. Paths outside `/api/v1` answer `404` without asking for credentials because
nothing is served there. (The JSON body parser runs before the request guard and authentication
check, so an unauthenticated write with malformed or oversized JSON receives `400` or `413` instead
of `401`; no data is read or written.)

```sh
# Health check stays public (200)
curl -i http://127.0.0.1:3001/api/v1/health

# Protected endpoints return 401 without credentials
curl -i http://127.0.0.1:3001/api/v1/applications

# Supply credentials to access protected endpoints (200)
curl -i -u 'yajob:<your-password>' http://127.0.0.1:3001/api/v1/applications
```

If testing through your domain or LAN host, replace `http://127.0.0.1:3001` with
`https://yajob.example.com` (or your LAN URL).

### When `ALLOWED_ORIGINS` is needed

Requests without an `Origin` header (such as `curl`, scripts, or mobile clients) do not need
`ALLOWED_ORIGINS`. Set `ALLOWED_ORIGINS` only when:

- A browser application on a different origin calls the API (for example `http://localhost:3000`),
  or
- A reverse proxy rewrites the `Host` header to `127.0.0.1:3001` instead of preserving the public
  hostname, in which case browser `Origin` headers will not match `Host` unless you list the public
  origin (for example `ALLOWED_ORIGINS=https://yajob.example.com`).

Note that `ALLOWED_ORIGINS` tells the request guard which origins to accept; it does not add CORS
response headers.

## 5. Backup and restore

The backup and restore commands require a POSIX shell such as `bash` or `zsh`. On Windows, use WSL
or Git Bash: PowerShell redirection corrupts binary SQLite files.

### Backing up

Back up the database safely while the API is running:

```sh
docker compose exec -T api backup > yajob-backup.db
```

When the API is stopped, use `run` instead:

```sh
docker compose run --rm -T api backup > yajob-backup.db
```

Do not copy `yajob.db` directly while the API is running. A failed backup can leave an empty or
partial file, so always check the command's exit code.

### Scheduled backups with cron

Create a small backup script in a directory you own (for example
`$HOME/.local/bin/yajob-backup.sh`, creating `$HOME/.local/bin` with
`mkdir -p "$HOME/.local/bin"` first) that writes to a temporary file and renames it into place only
on success, removing the temporary file if anything fails:

```sh
#!/bin/sh
set -eu
umask 077

cd /path/to/yajob
backup_dir="${HOME}/yajob-backups"
mkdir -p "$backup_dir"
tmp="${backup_dir}/yajob-$(date +%Y%m%d).db.tmp"
trap 'rm -f "$tmp"' EXIT

docker compose exec -T api backup > "$tmp"
mv "$tmp" "${tmp%.tmp}"
```

Make it executable (`chmod +x "$HOME/.local/bin/yajob-backup.sh"`) and call it from your crontab
(keeping the logic in a script avoids `%` characters in the crontab, where an unescaped `%` ends
the command and turns the rest into standard input, so any `%` in a crontab entry must be escaped
as `\%`):

```cron
0 3 * * * "$HOME/.local/bin/yajob-backup.sh"
```

### Restoring

To restore a backup (replacing the current database), stop the API first and make sure no other
`docker compose run` or `docker compose exec` command (such as a scrape) is running, because it
would keep writing to the old file:

```sh
docker compose stop api
docker compose run --rm -T api restore < yajob-backup.db
docker compose up -d --wait
```

Every restore saves the previous database as `yajob.db.before-restore-<timestamp>` inside `/data`
and never deletes earlier copies. List kept copies and remove ones you no longer need:

```sh
docker compose run --rm api ls -la /data
docker compose run --rm api sh -c 'rm -f /data/yajob.db.before-restore-<timestamp>*'
```

A backup from an older version of YaJob is migrated automatically when the API starts. Restoring a
backup created by a newer version is not supported.

## 6. Upgrading and rolling back

### Upgrading

1. Take a backup before changing anything:

   ```sh
   docker compose exec -T api backup > "yajob-backup-$(date +%Y%m%d-%H%M%S).db"
   ```

2. Pull the latest changes and rebuild:

   ```sh
   git pull
   docker compose up -d --build --wait
   ```

   Pending Prisma migrations run automatically before the API starts listening.

### Rolling back

If you need to return to the previous version, check out the previous commit or tag, restore the
backup you took before upgrading, and start the container again:

```sh
git checkout <previous-commit-or-tag>
docker compose stop api
docker compose run --rm -T api restore < yajob-backup-YYYYMMDD-HHMMSS.db
docker compose up -d --build --wait
```

`git checkout` leaves the repository in a detached `HEAD` state. Run `git switch main` before your
next upgrade (`git pull`).

## 7. Troubleshooting and uninstalling

### `403 Forbidden`

The request guard rejected either the `Host` header or the `Origin` header:

- If you are reaching the API by a LAN IP, LAN hostname, or reverse proxy domain, add that host
  (without port or scheme) to `ALLOWED_HOSTS` in `.env`.
- If a browser app sends a cross-origin `Origin` header, or your reverse proxy rewrites `Host`, add
  the public origin (`https://...`) to `ALLOWED_ORIGINS` in `.env`.
- Apply changes with `docker compose up -d --wait`.

### `401 Unauthorized`

- Check that you are sending `Authorization: Basic ...` (or `curl -u user:pass`).
- Remember that `AUTH_USERNAME` and `AUTH_PASSWORD` are not trimmed, and unquoted `$` characters
  in `.env` are expanded by Compose. Wrap `AUTH_PASSWORD` in single quotes and re-run
  `docker compose up -d --wait`.
- Remember that only exact `GET` and `HEAD` requests to `/api/v1/health` and `/api/v1/openapi.json`
  work without credentials (trailing slashes or different casing return `401`).

### Port already in use

If another service is already bound to port `3001`, set a different host port in `.env`:

```dotenv
PUBLISH_PORT=3002
```

Then run `docker compose up -d --wait` and reach the API on `http://127.0.0.1:3002`.

### Invalid `PUBLISH_ADDRESS`

If `PUBLISH_ADDRESS` is set to a hostname or anything other than an IPv4 or IPv6 address (with or
without brackets, such as `::1` or `[::1]`), `docker compose up` fails immediately with
`invalid IP address` before a container is created. Fix `PUBLISH_ADDRESS` in `.env` and run
`docker compose up -d --wait`.

### Container keeps restarting

An invalid environment variable stops the API at startup with a list of problems. Inspect the logs:

```sh
docker compose logs api
```

Common causes: setting `AUTH_USERNAME` or `AUTH_PASSWORD` only in your shell or another `--env-file`
instead of the `.env` file next to `docker-compose.yml`, setting one without the other, leaving
either empty or whitespace-only, or putting `:` in `AUTH_USERNAME`. Fix `.env` and run
`docker compose up -d --wait`.

### Uninstalling

To stop and remove the container while **keeping** your database volume:

```sh
docker compose down
```

> [!WARNING]
> Adding `-v` (`docker compose down -v`) permanently deletes the `yajob-data` Docker volume,
> including your SQLite database, all saved job offers, search profiles, and application history.
> Take a backup first if you might ever want that data again.

To remove the container, the data volume, and the local image completely:

```sh
docker compose down -v --rmi local
```
