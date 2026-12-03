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

Settings come from environment variables, optionally loaded from `apps/api/.env`. Every variable
has a default, so the API runs with no configuration. See [`.env.example`](.env.example) for the
full list. The API validates them with zod at startup and refuses to start if one is invalid.

| Variable    | Default       | Description                                                       |
| ----------- | ------------- | ----------------------------------------------------------------- |
| `NODE_ENV`  | `development` | `development` logs human-readable lines; anything else logs JSON. |
| `HOST`      | `127.0.0.1`   | Interface to listen on. Use `0.0.0.0` to opt in to your network.  |
| `PORT`      | `3001`        | TCP port.                                                         |
| `LOG_LEVEL` | `info`        | Minimum pino log level.                                           |

## Modules

The API is a modular monolith: one Nest module per service in `src/modules/<name>/`.

- A module's `index.ts` is its **public API**. Code outside the module imports only that file.
  `pnpm lint` fails (`boundaries/dependencies`) when anything imports another module's internals.
- Modules react to each other through in-process events (`@nestjs/event-emitter`): emit with
  `EventEmitter2`, listen with `@OnEvent`. Export the event names and payload types from the
  emitting module's `index.ts`.
- HTTP endpoints implement a procedure of the shared contract with `@Implement` from `@orpc/nest`
  (see `src/modules/health`). Contract paths are relative to `/api/v1`.
