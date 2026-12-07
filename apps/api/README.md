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

| Variable    | Default       | Description                                                       |
| ----------- | ------------- | ----------------------------------------------------------------- |
| `NODE_ENV`  | `development` | `development` logs human-readable lines; anything else logs JSON. |
| `HOST`      | `127.0.0.1`   | Interface to listen on. Use `0.0.0.0` to opt in to your network.  |
| `PORT`      | `3001`        | TCP port.                                                         |
| `LOG_LEVEL` | `info`        | Minimum pino log level.                                           |

Each HTTP request is logged at `info` (failures at `error`), except successful
`GET /api/v1/health` checks, which are logged at `debug` so container healthchecks do not flood
the logs.

## Testing

```sh
pnpm --filter @yajob/api test           # unit tests (src/**/*.test.ts) and API tests (test/)
pnpm --filter @yajob/api test:coverage  # coverage report in coverage/
```

Tests run in an isolated environment (`test/setup.ts`): the variables above are cleared and
`NODE_ENV=test` and `LOG_LEVEL=silent` are set, so neither the shell nor `.env` leaks in. Tests
that need a database must use a dedicated one per test, never the development database. See
[Testing in CONTRIBUTING.md](../../CONTRIBUTING.md#testing) for the conventions and the fixture
rules.

## Modules

The API is a modular monolith: one Nest module per service in `src/modules/<name>/`.

- A module's `index.ts` is its **public API**. Code outside the module imports only that file.
  `pnpm lint` fails (`boundaries/dependencies`) when anything imports another module's internals.
- Modules react to each other through in-process events (`@nestjs/event-emitter`): emit with
  `EventEmitter2`, listen with `@OnEvent`. Export the event names and payload types from the
  emitting module's `index.ts`.
- HTTP endpoints implement a procedure of the shared contract with `@Implement` from `@orpc/nest`
  (see `src/modules/health`). Contract paths are relative to `/api/v1`.
