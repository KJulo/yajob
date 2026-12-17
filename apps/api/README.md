# @yajob/api

YaJob backend, built with NestJS. It serves the versioned REST API under `/api/v1`, implementing
the oRPC contracts from [`@yajob/shared`](../../packages/shared), and ships the `yajob` command line
tool (see [CLI](#cli)).

## Running

From the repository root:

```sh
pnpm --filter @yajob/api dev     # rebuild on change and restart (pretty logs)
pnpm build && pnpm --filter @yajob/api start
curl http://127.0.0.1:3001/api/v1/health
```

## CLI

The `yajob` command line tool runs the same Nest modules as the API, in-process, without an HTTP
server: same configuration, database and services. Build once, then run it from the repository
root (or from `apps/api`):

```sh
pnpm build
pnpm yajob --help                             # list the commands
pnpm yajob help <command>                     # one command's options
pnpm yajob sources                            # job sources and whether they are enabled
pnpm yajob list --since 7d --keyword react    # list stored offers as a table
pnpm yajob export --format csv --out jobs.csv # export stored offers to CSV or JSON
```

### Search profiles

A search profile holds what a scrape searches for: include keywords (expanded with synonyms and
EN/ES variants before they reach the sources), exclude keywords that discard a job, an optional
location and the accepted work modes. Names are unique ignoring case, and every command takes a
profile's name (any case) or id.

```sh
pnpm yajob profile add Frontend --include "Frontend Developer,React" --exclude Internship \
  --location Chile --work-mode remote,hybrid
pnpm yajob profile list            # alias: ls
pnpm yajob profile show frontend   # the profile and the expanded terms a scrape searches for
pnpm yajob profile remove frontend # alias: rm; deletes its matches, keeps its scrape runs as history
```

`--include`, `--exclude` and `--work-mode` take comma-separated values and can be repeated. A
profile needs at least one include keyword, and a keyword cannot be both included and excluded.

### Scraping

```sh
pnpm yajob scrape --profile Frontend --source getonbrd
pnpm yajob scrape --profile Frontend --source linkedin,getonbrd --keywords "fullstack,frontend" \
  --location Chile --remote --since 24h
```

With one saved profile it is selected automatically; with several, choose one with `--profile`.
Without `--source`, all enabled sources run. See `yajob sources` and `ENABLED_JOB_SOURCES` to
configure restricted sources. Overrides apply only to this run; exclude keywords stay in effect.
Durations use minutes, hours, days or weeks, with a minimum of `24h`; durations that are not a whole
number of days round up with a notice (for example `36h` becomes 2 days). Overriding keywords,
location or work mode to values that differ from the profile stores offers but does not save matches
to the profile and records the run with `searchProfileId: null` (so it does not count for
`yajob list --new`); `--since` alone (or overrides matching the profile) keeps the profile id and
still saves matches. For two-phase sources, each listing without cached detail that passes the age,
work-mode, exclude-keyword and (when the source does not filter location server-side) location
filters costs a detail request, including postings stored earlier without detail, except unpublished
postings still within their 24-hour cooldown (which cost no request). Include keywords are checked
after detail fetching. Detail is cached using `detailFetchedAt`, and unpublished postings are
rechecked at most every 24 hours. A rate limit or block stops detail requests for the rest of the
run. Use `--no-details` to skip these requests; stored detail is still applied to filtering.
Confirmed gone postings stay unpublished; after the cooldown they are skipped as unknown until
detail can be rechecked, with a run note when rechecking is unavailable. `--with-details` remains
accepted for compatibility but prints a deprecation warning. The summary reports counts per source
and in total. `NEW` and `UPDATED` count every posting the run stored (including detailed postings
rejected by the filters and newly gone ones), so they can exceed `MATCHED`. `DUPLICATES` counts
matched postings of this run that duplicate another source's posting (hidden in views that hide
duplicates), counted on every run that sees them. A failed source or no runs exits with code 1;
interrupting a scrape once aborts gracefully and prints its summary. SIGINT exits with code 130 and
SIGTERM with code 143 (the conventional 128 plus signal number). A second interrupt attempts for up
to one second to mark running rows owned by this process failed before exiting. A later scrape
recovers running rows whose recorded local owner process no longer exists, and any running row older
than 12 hours, including legacy rows without owner information. A long-running scrape that finishes
after recovery can still record its final result.

`pnpm yajob` runs the compiled `dist/cli.js`, so rebuild after changing the code. The package also
declares it as its `yajob` binary.

- **Output.** A command's result goes to stdout, so it can be piped. Logs, warnings and errors go
  to stderr. The CLI logs from `warn` up unless `LOG_LEVEL` is set in the environment or `.env`.
- **Exit codes.** `0` on success, `1` on any failure (an invalid environment, an unknown command or
  option, an error in the command), or the code of a `CliError`. Failures print as one
  `yajob: <message>` line.
- **Configuration.** The same variables as the API (see [Configuration](#configuration)), including
  `DATABASE_URL` and `ENABLED_JOB_SOURCES`.

### Listing and exporting offers

Both `yajob list` and `yajob export` sort newest first (`firstSeenAt` descending) and hide
cross-source duplicates (`duplicateOfId != null`) and unpublished offers (`unpublishedAt != null`)
by default; pass `--all` to include them. `yajob list` prints a table with columns `TITLE`,
`COMPANY`, `SOURCE`, `WORK MODE`, `FOUND` (`firstSeenAt` as `YYYY-MM-DD`) and `URL`.

```sh
pnpm yajob list [--source a,b] [--since 7d] [--keyword text] [--new] [--limit 50] [--all]
pnpm yajob export --format csv|json [--out file] [--source a,b] [--since 7d] [--keyword text] [--new] [--limit n] [--all]
```

- `--source`: comma-separated or repeatable registered source ids (for example `getonbrd,linkedin`).
- `--since`: offers first seen within a duration (`30m`, `24h`, `7d`, `2w`).
- `--keyword`: repeatable or comma-separated case- and accent-insensitive filter matched against
  title, company or tags (an offer matches if any keyword matches).
- `--new`: offers first found by the latest finished scrape (`succeeded` or `partial`) of each
  source and existing (not deleted) profile (runs of deleted profiles and sources with no finished
  runs are ignored; offers inserted by a run that ended `failed` never count as new).
- `--limit`: positive integer (`list` defaults to `50` and prints a `Showing N of M offers` notice
  on stderr when truncated; `export` has no limit by default).
- `export --format csv`: RFC 4180 CSV with CRLF line endings, a leading UTF-8 BOM (`\uFEFF`) so
  Excel and Google Sheets open accented text cleanly, `tags` joined with `"; "` for spreadsheet
  readability, and formula-injection guarding (`'` prefix on string cells starting with a tab or CR,
  or whose first non-whitespace character is `=`, `+`, `-` or `@`; numeric columns stay plain
  numbers).
- `export --format json`: pretty-printed UTF-8 JSON array without a BOM, with ISO-8601 dates and
  `tags` kept as an array of strings.
- Without `--out`, output goes to stdout; with `--out`, the parent directory must exist and a
  summary line is written to stderr.

### Tracking applications

```sh
pnpm yajob apply <jobId|url> [--note "text"] [--status saved|applied]
pnpm yajob status <applicationId> <status> [--note "text"]
pnpm yajob note <applicationId> "text"
pnpm yajob remind <applicationId> --in <duration>|--clear
pnpm yajob reminders
pnpm yajob applications [--status saved,applied] [--since 7d]
```

`apply` defaults to `applied` and snapshots the stored offer's details when given an id or matching URL.
Status values are `saved`, `applied`, `interviewing`, `offer`, `rejected`, and `withdrawn`;
transitions follow the application pipeline. The applications table is ordered by latest activity.
Its `--status` filter accepts comma-separated or repeated values, and `--since` filters by last
activity using durations such as `30m`, `24h`, `7d`, or `2w`.

Notes accept multiple lines and tabs; other invisible and control characters are rejected.

### Adding a command

Commands use [nest-commander](https://nest-commander.jaymcdoniel.dev/). Each command is one Nest
module in `src/cli/commands/<name>/`, listed in `CLI_COMMAND_MODULES`
(`src/cli/commands/index.ts`):

```ts
// src/cli/commands/example/example.command.ts
@Command({ name: 'example', description: 'One line shown in yajob --help' })
export class ExampleCommand extends CommandRunner {
  constructor(
    private readonly registry: JobProviderRegistry, // from modules/discovery/index.ts
    private readonly output: CliOutput,
  ) {
    super();
  }

  async run(args: string[], options: ExampleOptions): Promise<void> {
    this.output.line('result'); // stdout; use output.warn() for notices on stderr
  }
}

// src/cli/commands/example/example.module.ts
@Module({ imports: [DiscoveryModule], providers: [ExampleCommand] })
export class ExampleCommandModule {}
```

- Import service modules and their services through their public API (`modules/<name>/index.ts`);
  the shared core (config, logging, database, HTTP client) is already loaded by `CliModule`.
  `pnpm lint` rejects imports of module internals, and modules cannot import the CLI.
- Print through the injected `CliOutput`, never `console` or `process.stdout`, so tests can read
  the output. Throw `CliError` for an expected failure (bad input) to print its message without a
  stack trace.
- Test commands in-process with `runCli(args, { streams })` from `src/cli/run-cli.ts`, as
  `test/cli.e2e.test.ts` does.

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

| Variable                | Default                | Description                                                                                                                                                                                  |
| ----------------------- | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`              | `development`          | `development` logs human-readable lines; anything else logs JSON.                                                                                                                            |
| `HOST`                  | `127.0.0.1`            | Interface to listen on. Use `0.0.0.0` to opt in to your network.                                                                                                                             |
| `PUBLISH_ADDRESS`       | unset                  | Host IP address Docker publishes the API port on (IPv4, or IPv6 with or without brackets). Used to warn when exposed without auth.                                                           |
| `AUTH_USERNAME`         | unset                  | Optional HTTP Basic auth username (must be set with `AUTH_PASSWORD`; no `:`, control chars, or whitespace-only; not trimmed; wrap in single quotes in `.env` so `#` does not cut the value). |
| `AUTH_PASSWORD`         | unset                  | Optional HTTP Basic auth password (must be set with `AUTH_USERNAME`; no control chars or whitespace-only; not trimmed; wrap in single quotes in `.env` so `#` does not cut the value).       |
| `ALLOWED_HOSTS`         | unset                  | Additional trusted host names or IP addresses, comma-separated without ports.                                                                                                                |
| `ALLOWED_ORIGINS`       | unset                  | Additional trusted HTTP or HTTPS origins, comma-separated. Does not enable CORS.                                                                                                             |
| `PORT`                  | `3001`                 | TCP port.                                                                                                                                                                                    |
| `LOG_LEVEL`             | `info`                 | Minimum pino log level.                                                                                                                                                                      |
| `DATABASE_URL`          | `file:./data/yajob.db` | SQLite file. Relative paths resolve from `apps/api`.                                                                                                                                         |
| `FOLLOW_UP_DAYS`        | `7`                    | Days after application activity before a follow-up is due (1–365).                                                                                                                           |
| `ENABLED_JOB_SOURCES`   | unset                  | Comma-separated job sources to enable. Unset: every source except the opt-in restricted ones.                                                                                                |
| `LINKEDIN_MAX_PAGES`    | `10`                   | Maximum LinkedIn listing pages (10 cards each) per search run before stopping as partial (`1`–`100`).                                                                                        |
| `LINKEDIN_FETCH_DETAIL` | `false`                | Enable LinkedIn `fetchDetail()` requests (off by default; each detail fetch costs an extra ≥ 30 s call).                                                                                     |

`AUTH_EXPECTED` is internal to `docker-compose.yml`; do not set it.

The `HTTP_*` variables configure the outbound HTTP client; see
[Outbound HTTP client](#outbound-http-client).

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

## Outbound HTTP client

Job source providers call the network through the shared `HttpClient` from `src/http` (import it
from `src/http/index.ts`; `pnpm lint` rejects imports of its internals). `HttpClientModule` is
global, so a provider just injects `HttpClient`. It is a thin layer over Node's built-in `fetch`
(undici), with no extra dependency:

```ts
const { body } = await this.http.getJson('getonbrd', url); // body: unknown, parse it with zod
const page = await this.http.getText('linkedin', url, { headers: { 'Accept-Language': 'en-US' } });
```

- **Honest identity.** Every request sends `User-Agent: YaJob/<version> (+https://github.com/KJulo/yajob)`
  (the version comes from `apps/api/package.json`), or `HTTP_USER_AGENT` if set. Callers cannot set
  `User-Agent` or `Cookie`, there is no cookie jar, and `HTTP_USER_AGENT` must start with
  `YaJob/<version>` and include the repository URL (with an optional `; <contact>` suffix); browser
  or unrelated user agents are rejected at startup. See the provider rules in
  [CONTRIBUTING.md](../../CONTRIBUTING.md#adding-a-new-job-source).
- **Pacing and per-source policies.** Each source key (a plain string such as `getonbrd` or
  `linkedin`) gets one rate limiter, kept for the lifetime of the process (sources are a small fixed
  set, not user input) and shared by every request to that source. It spaces starts by a minimum
  interval plus random jitter and caps concurrency. Retries are paced too. Unknown sources get the
  conservative `HTTP_*` defaults. A provider module gives its source its own policy at startup via
  `http.registerSource(source, preset)` without touching core HTTP config; operator overrides in
  `HTTP_SOURCE_OVERRIDES` (validated JSON keyed by source) win over both defaults and registered
  presets.
- **Retries.** Only `GET` and `HEAD` are retried: on network errors, timeouts and the statuses in
  `HTTP_RETRY_STATUSES` (`429` and `5xx`; other `4xx` never are), up to `HTTP_MAX_ATTEMPTS`, with
  exponential backoff and full jitter. A `Retry-After` header (seconds or HTTP date, clamped to
  24 hours so oversized values never produce an invalid `Date`) replaces the backoff, and a wait
  longer than `retryMaxDelayMs` is never accepted by a single request.
- **`429 Too Many Requests`.** A `429` sets a source-wide cooldown to at least `rateLimitCooldownMs`
  (or `Retry-After` if longer, clamped to 24 hours) — kept in full, independent of `retryMaxDelayMs`.
  When `stopOn429` is enabled (as on LinkedIn), the request throws `RateLimitedError` immediately
  without retrying, even if `Retry-After` is short. Otherwise it retries up to `maxRateLimitRetries`
  times while the wait fits within `retryMaxDelayMs`. Any queued or later request to a cooling-down
  source waits for the full cooldown or fails immediately with `RateLimitedError` (`retryAt`) when
  the remaining cooldown exceeds `retryMaxDelayMs`. The provider should end its run for that source
  as partial and not call it again before `retryAt` (backing off further on consecutive rate-limited
  runs is the scheduler's job).
- **Timeouts and cancellation.** Each attempt has a timeout (`HTTP_TIMEOUT_MS`, or `timeoutMs` per
  call) that covers the headers and the body. A caller's `signal` cancels the request immediately —
  including while queued behind another request, sleeping for pacing/backoff, or in flight — and
  rejects with `signal.reason` without leaking listeners or timers.
- **Errors.** `HttpStatusError` (non-`2xx` answer, with `status`: a provider can treat `404` as a
  removed posting), its subclass `RateLimitedError`, `TimeoutError` and `NetworkError`. All extend
  `HttpClientError`, which carries the `source`, the logged `url` and the number of `attempts`.
- **Logging.** One line per attempt through pino, with `source`, `method`, `url`, `status` (or
  `error`), `latencyMs` and `attempt`. Successes and non-retried `4xx` are logged at `info`; retries
  (with `retryInMs`), `5xx`, network failures and rate limiting (with `retryAt`) at `warn`. Bodies
  and headers are never logged, and query parameter values are redacted to `[REDACTED]` by default
  (keys stay) unless the parameter is in a small allowlist of known-safe search and paging names.

Exported source presets (`GETONBRD_SOURCE_POLICY`, `LINKEDIN_SOURCE_POLICY` from `src/http/index.ts`,
derived from [`docs/sources/`](../../docs/sources)) are meant to be registered by their provider
modules (YAJ-18 / YAJ-20) via `http.registerSource(...)`:

| Source     | Interval | Jitter | Concurrency | Cooldown after a `429`          | Why                                                                                                   |
| ---------- | -------- | ------ | ----------- | ------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `getonbrd` | 500 ms   | 0      | 1           | ≥ 10 s, then retry once         | Its documented limit is 20 requests every 5 s per IP ([getonbrd.md](../../docs/sources/getonbrd.md)). |
| `linkedin` | 30 s     | 0–10 s | 1           | ≥ 5 min, `stopOn429` (no retry) | `429`s at 7 s and 15 s spacing, none at ≥ 20 s ([linkedin.md](../../docs/sources/linkedin.md)).       |
| others     | 1 s      | 0      | 1           | ≥ 30 s, then retry once         | Conservative default for a source without a registered preset.                                        |

Every field can be overridden per source with `HTTP_SOURCE_OVERRIDES` (or globally with the `HTTP_*`
defaults) in [`.env.example`](.env.example). The client does not depend on Nest: tests construct it
with `new HttpClient(config, { clock })`, injecting a fake or manual clock so backoff and pacing
never really wait (see `test/http.ts`, which also has a local mock server).

## Modules

The API is a modular monolith: one Nest module per service in `src/modules/<name>/`.

- A module's `index.ts` is its **public API**. Code outside the module imports only that file.
  `pnpm lint` fails (`boundaries/dependencies`) when anything imports another module's internals.
- Modules react to each other through in-process events (`@nestjs/event-emitter`): emit with
  `EventEmitter2`, listen with `@OnEvent`. Export the event names and payload types from the
  emitting module's `index.ts`.
- Job sources plug into the discovery module as provider modules (see
  [`docs/job-providers.md`](../../docs/job-providers.md)). `ScrapeRunService` runs them for a
  search profile, one `ScrapeRun` per source (see
  [Scrape runs](../../docs/job-providers.md#scrape-runs)).
- HTTP endpoints implement a procedure of the shared contract with `@Implement` from `@orpc/nest`
  (see `src/modules/health`). Contract paths are relative to `/api/v1`.

### Get on Board live smoke check

To make one opt-in request to the public API and print up to three normalized titles and
companies, run:

```sh
GETONBRD_SMOKE=1 pnpm --filter @yajob/api exec vitest run src/modules/discovery/sources/getonbrd/provider.test.ts -t 'smoke:'
```

The default test suite skips this check. It stops after the first page and does not persist jobs.

## REST API

HTTP Basic authentication is optional and enabled when both `AUTH_USERNAME` and `AUTH_PASSWORD` are configured. When enabled, only `GET`/`HEAD` on `/api/v1/health` and `/api/v1/openapi.json` stay public; every other path under `/api/v1` (including other methods, spellings, and unknown paths) fails closed with `401`, while paths outside `/api/v1` answer `404` without asking for credentials because nothing is served there. Because the Express JSON body parser runs before the request guard and authentication middleware, an unauthenticated write with malformed or oversized JSON returns `400` or `413` instead of `401` (no data is read or written). When no credentials are configured and the API is exposed beyond loopback (`PUBLISH_ADDRESS` if set, otherwise `HOST`), the server logs a startup warning; see [`docs/self-hosting.md`](../../docs/self-hosting.md) for deployment and TLS guidance.

Requests must use a trusted Host and, when present, a trusted Origin. Loopback names and a specific configured `HOST` are trusted; add any LAN name used to reach the API to `ALLOWED_HOSTS`, particularly when `HOST` is `0.0.0.0` or `::`. An Origin must match the request Host and port or be listed in `ALLOWED_ORIGINS`; for example, add `http://localhost:3000` for a web app on another port. The scheme of a same-host Origin is not compared because behind a TLS proxy the API only sees HTTP. A reverse proxy should preserve the Host header, and its public name must be in `ALLOWED_HOSTS`; if it rewrites Host, list the public origin in `ALLOWED_ORIGINS`. This setting does not enable CORS. Write requests require `application/json`. Docker's loopback health check remains allowed when listening on `0.0.0.0`.

The API listens on `127.0.0.1` by default (`HOST` overrides it) and serves endpoints under `/api/v1`. `GET /jobs` accepts repeatable `source`, `keyword`, and `workMode` parameters, plus `since` (ISO 8601), `new`, `includeAll`, `profile`, `limit` (1–200, default 50), and `cursor`. Keywords match any term, ignoring case and accents. `GET /jobs/{id}` returns the full description and company URL.

List responses include the filter's `total` and a `nextCursor`; pass that value as `cursor` to fetch the next page until it is null. Results are ordered by first seen time descending, then ID ascending. The generated OpenAPI document is available at `/api/v1/openapi.json`.
