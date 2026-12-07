# @yajob/api

YaJob backend, built with NestJS. It serves the versioned REST API under `/api/v1`, implementing
the oRPC contracts from [`@yajob/shared`](../../packages/shared).

## Running

From the repository root:

```sh
pnpm --filter @yajob/api dev     # rebuild on change and restart (pretty logs)
pnpm build && pnpm --filter @yajob/api start
curl http://127.0.0.1:3001/api/v1/health
```

## Configuration

Settings come from environment variables, optionally loaded from `apps/api/.env`. The file is
located relative to the package, not the working directory, so it applies whether the API is
started from the repository root, from `apps/api` or from a container. Variables already set in
the process environment take precedence over the file, and the file is ignored when
`NODE_ENV=test` so tests never depend on a local `.env`. Every variable has a default, so the API
runs with no configuration. See [`.env.example`](.env.example) for the full list. The API validates
them with zod at startup and refuses to start if one is invalid.

Any startup failure (an invalid variable, a port already in use, a failing module hook) is logged
once and the process exits with code 1.

| Variable              | Default                | Description                                                                                   |
| --------------------- | ---------------------- | --------------------------------------------------------------------------------------------- |
| `NODE_ENV`            | `development`          | `development` logs human-readable lines; anything else logs JSON.                             |
| `HOST`                | `127.0.0.1`            | Interface to listen on. Use `0.0.0.0` to opt in to your network.                              |
| `PORT`                | `3001`                 | TCP port.                                                                                     |
| `LOG_LEVEL`           | `info`                 | Minimum pino log level.                                                                       |
| `DATABASE_URL`        | `file:./data/yajob.db` | SQLite file. Relative paths resolve from `apps/api`.                                          |
| `ENABLED_JOB_SOURCES` | unset                  | Comma-separated job sources to enable. Unset: every source except the opt-in restricted ones. |

Each HTTP request is logged at `info` (failures at `error`), except successful
`GET /api/v1/health` checks, which are logged at `debug` so container healthchecks do not flood
the logs.

## Testing

```sh
pnpm --filter @yajob/api test           # unit tests (src/**/*.test.ts) and API tests (test/)
pnpm --filter @yajob/api test:coverage  # coverage report in coverage/
```

Tests run in an isolated environment (`test/setup.ts`): the variables above are cleared and
`NODE_ENV=test`, `LOG_LEVEL=silent` and `DATABASE_URL=file::memory:` are set, so neither the shell
nor `.env` leaks in. Tests that need tables create a dedicated database per test with
`createTestDatabase()` from `test/database.ts` (a temporary SQLite file with the migrations
applied), never the development database. See
[Testing in CONTRIBUTING.md](../../CONTRIBUTING.md#testing) for the conventions and the fixture
rules.

## Database

Data is stored in SQLite through [Prisma](https://www.prisma.io/) 7 with the
`@prisma/adapter-better-sqlite3` driver adapter. By default the database is
`apps/api/data/yajob.db`, which Git ignores. Relative `DATABASE_URL` paths are resolved from
`apps/api`, not from the working directory, so the API, the seed and the Prisma CLI always open the
same file, and the directory is created when missing. The URL is a plain `file:<path>`: query
parameters (`?connection_limit=1`) are rejected, because the driver would treat them as part of the
file name.

- Schema: [`prisma/schema.prisma`](prisma/schema.prisma). Model decisions:
  [`docs/data-model.md`](../../docs/data-model.md).
- Migrations: [`prisma/migrations/`](prisma/migrations), committed.
- CLI configuration: [`prisma.config.ts`](prisma.config.ts). It reads `DATABASE_URL` the same way
  as the API (process environment first, then `apps/api/.env`).
- The client is generated into `src/generated/prisma/` (ignored by Git, ESLint and Prettier).
  `pnpm install` and `pnpm build` generate it, so neither needs an existing database. The
  `postinstall` step ([`scripts/postinstall.mjs`](scripts/postinstall.mjs)) skips generation when
  the Prisma CLI is not installed, as in `pnpm install --prod`: a production image builds in a stage
  with dev dependencies, and the compiled client ships inside `dist`.

Code uses the injectable `PrismaService` from `src/database` (`DatabaseModule` is global). It
connects during `app.init()`, so a database that cannot be opened stops the bootstrap, and it
disconnects on `app.close()`. Import the model types and enums from `src/database/index.ts` too:
`pnpm lint` rejects imports of `src/generated` or of `src/database` internals from anywhere else.

Commands, from `apps/api` (or with `pnpm --filter @yajob/api <script>` from the root):

| Command            | What it does                                                                        |
| ------------------ | ----------------------------------------------------------------------------------- |
| `pnpm db:migrate`  | Apply pending migrations; after a schema change, create one (`prisma migrate dev`). |
| `pnpm db:deploy`   | Apply pending migrations only, never create one (`prisma migrate deploy`).          |
| `pnpm db:seed`     | Build, then create the example search profile "Fullstack / Frontend" if missing.    |
| `pnpm db:generate` | Regenerate the Prisma client after editing the schema.                              |
| `pnpm db:studio`   | Browse the data in Prisma Studio.                                                   |

A fresh setup is `pnpm db:deploy && pnpm db:seed`.

The seed only creates what is missing: when a profile named "Fullstack / Frontend" exists, it is
left as is, so rerunning the seed never undoes your edits. It refuses to run with
`NODE_ENV=production` unless `ALLOW_PRODUCTION_SEED=true` is set. `prisma db seed` runs the same
compiled seed, also from the repository root with `--config apps/api/prisma.config.ts`.

### Postgres

The schema avoids SQLite-only features, so Postgres stays an option. Switching means setting
`provider = "postgresql"` in the schema, replacing the driver adapter in
`src/database/sqlite-adapter.ts` (for example `@prisma/adapter-pg`), relaxing the `file:` check on
`DATABASE_URL`, and generating a new initial migration for Postgres.

## Modules

The API is a modular monolith: one Nest module per service in `src/modules/<name>/`.

- A module's `index.ts` is its **public API**. Code outside the module imports only that file.
  `pnpm lint` fails (`boundaries/dependencies`) when anything imports another module's internals.
- Modules react to each other through in-process events (`@nestjs/event-emitter`): emit with
  `EventEmitter2`, listen with `@OnEvent`. Export the event names and payload types from the
  emitting module's `index.ts`.
- Job sources plug into the discovery module as provider modules (see
  [`docs/job-providers.md`](../../docs/job-providers.md)).
- HTTP endpoints implement a procedure of the shared contract with `@Implement` from `@orpc/nest`
  (see `src/modules/health`). Contract paths are relative to `/api/v1`.
