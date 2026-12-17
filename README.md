# YaJob

> Your own self-hosted job search headquarters.

[![CI](https://github.com/KJulo/yajob/actions/workflows/ci.yml/badge.svg)](https://github.com/KJulo/yajob/actions/workflows/ci.yml)
[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue.svg)](LICENSE)

YaJob collects job offers from several job boards into one deduplicated list, keeps track of
every application you send, and (later) lets any AI agent tailor your CV to each offer.

Clone it, run it, and own your job hunt: no accounts, no SaaS, and no data leaving your machine
unless you decide so.

> [!WARNING]
> YaJob is in **early development**. The foundations are being built and there is nothing usable
> yet. Follow the [roadmap](#roadmap) or [contribute](CONTRIBUTING.md).

## Why self-hosted?

- **Not a SaaS.** There is no hosted version, sign-up or central server. Each person runs their own
  instance.
- **Your data stays local.** A single SQLite file by default, easy to export. No telemetry.
- **One user per instance.** No multi-tenancy, no accounts to manage.
- **No AI lock-in.** CV tailoring works through an MCP server, so you can bring any agent, API key or
  local model.

## What it will do

1. **Job Discovery.** Search profiles with keyword synonyms (English/Spanish, accent-insensitive),
   pluggable job sources (GetOnBrd and LinkedIn's public listings first), deduplication and
   relevance scoring.
2. **Application Tracker.** A pipeline from `saved` to `applied`, `interviewing` and `offer` /
   `rejected`, with notes, dates, contacts and reminders.
3. **CV Tailoring (future).** Your CV as [JSON Resume](https://jsonresume.org/) data with versions,
   exposed to AI agents through an MCP server, plus PDF export.

Read the full [vision and scope](docs/VISION.md).

## Quickstart (development)

Requirements:

- [Node.js](https://nodejs.org/) 24 (see [`.nvmrc`](.nvmrc))
- [pnpm](https://pnpm.io/) 12 (`corepack enable` picks the pinned version)

```sh
git clone https://github.com/KJulo/yajob.git
cd yajob
pnpm install
pnpm build
```

| Command          | What it does                        |
| ---------------- | ----------------------------------- |
| `pnpm lint`      | Lint every package with ESLint      |
| `pnpm typecheck` | Type-check every package            |
| `pnpm build`     | Build every package                 |
| `pnpm format`    | Format the repository with Prettier |
| `pnpm yajob`     | Run the `yajob` CLI (after a build) |

## Run with Docker

With Docker and Compose installed, start the API and use the CLI:

```sh
docker compose up -d
docker compose run --rm api yajob profile list
```

On a new volume, start the server once and wait until it is healthy before using the CLI. After
updating the image, run `docker compose up -d` first and wait until it is healthy so the server
applies database migrations before CLI commands run.

Compose names the volume `<project>_yajob-data` (for example `yajob_yajob-data`) and stores
SQLite at `/data/yajob.db`. `docker compose down -v` deletes the volume and its data.

Back up the database safely while the API is running:

```sh
docker compose exec -T api backup > yajob-backup.db
```

When the API is stopped, use `docker compose run --rm -T api backup > yajob-backup.db` instead.
Do not copy `yajob.db` directly while the API is running. A failed backup can leave an empty or
partial file, so check the command's exit code.

The backup and restore commands need a POSIX shell such as bash or zsh. On Windows, use WSL or
Git Bash: PowerShell redirection corrupts binary data.

To restore a backup, replacing the current data, the API must be stopped and no other
`docker compose run` command (for example a scrape) may be running, because it would keep writing
to the old file:

```sh
docker compose stop api
docker compose run --rm -T api restore < yajob-backup.db
docker compose up -d --wait
```

Every restore keeps the previous database as `yajob.db.before-restore-<timestamp>` in the volume
(never deleting earlier copies). List kept copies with `docker compose run --rm api ls -la /data`
and remove ones you no longer need with
`docker compose run --rm api sh -c 'rm -f /data/yajob.db.before-restore-<timestamp>*'`. An older
backup is migrated on start. Restoring a backup from a newer version is not supported.

Without `-v`, `docker run` gives each container its own anonymous volume, and `--rm` deletes it.
To use a named volume explicitly:

```sh
docker run -d --init -p 127.0.0.1:3001:3001 -v yajob-data:/data <image>
```

The Compose port mapping exposes the API only on `127.0.0.1` by default. The API has no
authentication; `docker run -p 3001:3001` publishes it on every interface and exposes your data
to the network. A full self-hosting guide is planned in YAJ-35.

## Roadmap

| Phase                      | Deliverable                                                   |
| -------------------------- | ------------------------------------------------------------- |
| **0. Foundations**         | Monorepo, strict TypeScript, database, config, testing, CI    |
| **1. Job Discovery MVP**   | GetOnBrd and LinkedIn sources, keyword engine, dedup, CLI     |
| **2. Application Tracker** | Application pipeline, notes and reminders                     |
| **3. Web dashboard**       | Browse jobs and manage applications in a Next.js app          |
| **4. Self-hosting polish** | Docker Compose, scheduled scrapes, notifications, setup guide |
| **5. CV Tailoring**        | JSON Resume storage and versions, MCP server, PDF export      |

## Scraping disclaimer

YaJob only fetches publicly available job listings, through official APIs where they exist and
public pages otherwise. It never uses your login credentials or a logged-in session, and it uses
conservative rate limits.

You are responsible for how you use YaJob, including complying with each website's terms of
service and the laws that apply to you. YaJob is not affiliated with or endorsed by any of the job
boards it supports.

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) to get started and follow the
[Code of Conduct](CODE_OF_CONDUCT.md). To report a vulnerability, see [SECURITY.md](SECURITY.md).

## License

YaJob is licensed under the [GNU Affero General Public License v3.0](LICENSE). You can use, modify
and self-host it freely. If you offer a modified version as a network service, you must publish its
source code under the same license.
