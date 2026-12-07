# Contributing to YaJob

Thanks for your interest in YaJob! This guide explains how to set up the project, the conventions
we follow, and how to add a new job source.

By participating, you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Ground rules

- **English only.** Code, comments, docs, commits, issues and pull requests are written in English.
  Domain data such as Spanish search keywords is the exception.
- **Respect the principles.** YaJob is self-hosted and single-user: no SaaS features, user accounts
  or multi-tenancy. Read [docs/VISION.md](docs/VISION.md) before proposing large changes.
- **Open an issue first** for anything bigger than a small fix, so we can agree on the approach.

## Development setup

Requirements: Node.js 24 (see [`.nvmrc`](.nvmrc)) and pnpm 12 (`corepack enable` picks the pinned
version).

```sh
git clone https://github.com/KJulo/yajob.git
cd yajob
pnpm install   # also installs the Git hooks
pnpm build
```

Useful commands from the repository root:

| Command              | What it does                                     |
| -------------------- | ------------------------------------------------ |
| `pnpm lint`          | Lint every package                               |
| `pnpm lint:fix`      | Lint and auto-fix                                |
| `pnpm typecheck`     | Type-check every package, tests included         |
| `pnpm test`          | Run every package's tests                        |
| `pnpm test:coverage` | Run the tests with a coverage report per package |
| `pnpm build`         | Build every package                              |
| `pnpm format`        | Format the repository with Prettier              |

## Project structure

```
apps/
  api/        NestJS backend: REST API, CLI and MCP server (one module per service)
  web/        Next.js dashboard
packages/
  shared/     Shared types, zod schemas and API contracts
docs/         Vision, architecture and guides
```

- The backend is a **modular monolith**. A module never imports another module's internals or reads
  its tables; it uses the other module's public service API or events.
- API contracts and schemas live in `packages/shared`, so the backend and its clients share the
  same types.

## Coding conventions

- **Strict TypeScript.** `strict`, `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes` are
  on. Avoid `any`, non-null assertions and `@ts-expect-error`. If you really need one, explain why
  in a comment.
- **ESLint and Prettier** run on staged files before each commit. CI runs the same checks.
- Keep pull requests focused: one change per PR.

## Testing

Tests use [Vitest](https://vitest.dev/). Each package has its own `vitest.config.ts`, so you can run
one package's tests with `pnpm --filter @yajob/api test` (or `test:watch` while you work).
`pnpm test:coverage` writes an HTML and LCOV report to each package's `coverage/` folder, which is
git-ignored. CI runs `pnpm test` on every pull request.

- **Unit tests** sit next to the code they test: `src/config/env.ts` is tested by
  `src/config/env.test.ts`.
- **API tests** that boot the whole Nest application live in `apps/api/test/` (for example
  `health.e2e.test.ts`). They use `@nestjs/testing`, listen on a random local port and call the API
  with `fetch`.
- **Isolated environment.** `apps/api/test/setup.ts` removes every variable the API reads from the
  test process and sets `NODE_ENV=test` and `LOG_LEVEL=silent`. With `NODE_ENV=test` the API also
  ignores `apps/api/.env`, so neither your shell nor your local `.env` can change a test's result.
  Set any other variable a test needs inside the test.
- **Databases.** Tests that use a database must create a dedicated database for the test and never
  point at the development database. In `apps/api`, `createTestDatabase()` from `test/database.ts`
  creates a temporary SQLite file with the migrations applied. `test/setup.ts` sets
  `DATABASE_URL=file::memory:`, so a test that boots the whole app without its own database gets an
  empty in-memory one.
- **No network access.** Tests never call a real job board. Providers and parsers are tested
  against fixtures (see below).
- Tests are type-checked by `pnpm typecheck` and linted with the same type-aware rules as the rest
  of the code. Each package has a `tsconfig.test.json` that covers the tests and emits nothing; the
  build uses `tsconfig.json`, which excludes `*.test.ts`, so tests never end up in `dist`.
- In `apps/api`, Vitest compiles TypeScript with Oxc, configured to emit decorator metadata so
  Nest's constructor injection works in tests. Oxc supports that metadata only partially: it has
  no type information, so it cannot always infer a type the way `tsc` does (see
  [Vite's notes](https://vite.dev/guide/features#emitdecoratormetadata)). Injecting classes works,
  and `test/decorator-metadata.test.ts` fails if it breaks. If a dependency ever resolves wrongly
  in tests, use an explicit `@Inject()` or switch the transform to `unplugin-swc`.
- In `apps/api`, `@yajob/shared` resolves to the shared package's sources, so the tests do not need
  a prior `pnpm build`.

### Fixtures

Fixtures are recorded or hand-written responses from a job source. Parser tests read them instead of
calling the network.

- **Where:** responses from a source live in `docs/sources/fixtures/<source>/`, next to the research
  notes in `docs/sources/`. Each folder has a `README.md` that lists every file: the request, the
  status, the capture date and any edits. Add a row when you add a file. A small input that only
  makes sense for one test (an edge case you wrote by hand) can stay inline in the test, or in a
  `__fixtures__/` folder next to it.
- **How to load them:** in `apps/api`, use the helpers in `test/fixtures.ts`:

  ```ts
  // In apps/api/src/modules/discovery/getonbrd.parser.test.ts
  import { readFixture, readJsonFixture } from '../../../test/fixtures.js';

  const json = await readJsonFixture('getonbrd', 'search-jobs.json'); // unknown: parse it with zod
  const html = await readFixture('linkedin', '2026-12-03-job-posting-1000000011-with-salary.html');
  ```

- **No real job data.** Do not commit new responses recorded from a production site. Fixtures are
  public, and redistributing a source's job data can break its terms (GetOnBrd's Terms, Section
  7.1, forbid it). Use the source's sandbox when it has one (GetOnBrd does), or write a synthetic
  fixture by hand: keep the real markup or JSON structure, but use fake companies, jobs and IDs.
  The LinkedIn fixtures are built that way: real markup, synthetic job content.
- **No personal data and no tracking identifiers.** Replace names of people, profile links,
  per-request IDs, tracking IDs and CSRF tokens with deterministic placeholders such as
  `fixtureRefId0000000001==`, and say so in the folder's `README.md`. Never commit API keys, cookies
  or session tokens.
- **Format:** JSON fixtures are formatted with Prettier, which only changes whitespace. HTML
  fixtures are excluded from Prettier (`.prettierignore`) so the markup stays as served.

## Commits and pull requests

- Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/). A Git hook
  checks them. Examples:
  - `feat(discovery): add GetOnBrd provider`
  - `fix(applications): keep notes when an application is archived`
  - `docs: explain search profiles`
- Work on a branch and open a pull request against `main`. Direct pushes to `main` are blocked.
- PRs are squash-merged, so the **PR title** must also follow Conventional Commits.
- CI (format, lint, typecheck, build and tests) must pass before merging.
- Fill in the pull request template.

## Adding a new job source

Job Discovery is built around a `JobProvider` contract: each job board is one provider that fetches
offers and maps them to YaJob's common format, `NormalizedJob`. Adding a source means adding one
module; the contract, the registry and the rest of the core stay untouched. Open a
[new job source issue](https://github.com/KJulo/yajob/issues/new?template=new_job_source.yml) first,
and read [docs/job-providers.md](docs/job-providers.md) for the contract in detail.

1. **Research the source.** Write `docs/sources/<source>.md` like the existing notes: endpoints,
   terms of service and `robots.txt`, rate limits, and how its fields map to `NormalizedJob`. If its
   terms or `robots.txt` restrict automated access, it can only ship as an
   [opt-in restricted source](#opt-in-restricted-sources).
2. **Add fixtures** in `docs/sources/fixtures/<source>/`, following the [fixture rules](#fixtures).
3. **Write the parser** in `apps/api/src/modules/discovery/sources/<source>/`: a pure function that
   turns one source record into a `NormalizedJob`, tested against the fixtures. Fill every field;
   use `null` (or `[]`) for what the source does not give, never a guess. Keep text as published,
   and leave out personal data (recruiter names, profile links) and tracking parameters.
4. **Write the provider**, a class that implements one of the two provider kinds:
   - `SinglePhaseJobProvider` when the search results already hold every detail. `search()` yields
     jobs with `detailLevel: 'full'`.
   - `TwoPhaseJobProvider` when they are listing cards. `search()` yields `detailLevel: 'listing'`
     jobs and `fetchDetail(externalId)` returns the detail payload as a `FullJob` (leaving any
     listing-only fields `null` or `[]`, which callers preserve with `mergeJobDetail()`), or
     `{ status: 'gone' }` when the source confirms the posting no longer exists.

   Declare the source's `metadata`: a `jobSource('<source>')` id, display name, attribution URL,
   `restriction` (`null`, or `{ notice }` for a restricted source), the query filters it applies
   on its side, and a staleness TTL if its terms require one. `search()` must **return**
   `SEARCH_COMPLETE` only after the last result page, return `searchStopped('budget')` when it stops
   early on purpose, and throw a `JobProviderError` (`rate_limited`, `blocked`, `transient` or
   `fatal`) when a request fails. YaJob never treats jobs as removed after a partial search.

5. **Register it**: mark the class with `@RegisterJobProvider()`, list it in a Nest module, and add
   that module to `JOB_SOURCE_MODULES` in `apps/api/src/modules/discovery/sources/index.ts`:

   ```ts
   // apps/api/src/modules/discovery/sources/example/example.provider.ts
   @RegisterJobProvider()
   @Injectable()
   export class ExampleProvider implements SinglePhaseJobProvider {
     readonly metadata: JobSourceMetadata = {
       source: jobSource('example'),
       displayName: 'Example Jobs',
       url: 'https://jobs.example.com',
       restriction: null,
       serverFilters: ['location'],
       staleAfterHours: null,
     };

     async *search(query: SearchQuery, context: SearchContext): JobSearch<FullJob> {
       for (const keyword of query.keywords) {
         // Fetch every result page for `keyword` and yield each job once...
       }
       return SEARCH_COMPLETE;
     }
   }

   // apps/api/src/modules/discovery/sources/example/example.module.ts
   @Module({ providers: [ExampleProvider] })
   export class ExampleSourceModule {}
   ```

   The registry finds it at startup. Unless it is restricted, it is enabled by default; users can
   pick sources with `ENABLED_JOB_SOURCES` (see [`apps/api/README.md`](apps/api/README.md)).

6. **Test it** without network access: the parser against the fixtures, and the provider's paging,
   stop conditions and errors. The fake provider in `apps/api/test/fake-job-provider.ts` shows the
   expected behavior, and `consumeSearch()` reads a search the way the core does.

Every provider must follow these rules:

- Use official or public APIs first. Fall back to public pages only when no API exists.
- **Never** require the user's credentials or a logged-in session.
- Use conservative rate limits, and back off when the site answers `429 Too Many Requests`.
- Identify requests honestly: send a stable `User-Agent` such as
  `YaJob/<version> (+https://github.com/KJulo/yajob)`. Never impersonate a browser or rotate user
  agents.
- Respect the site's terms of service and `robots.txt`. The only exception is an
  [opt-in restricted source](#opt-in-restricted-sources).
- Include tests that run against fixtures, so parsers are tested without network access. Follow the
  [fixture rules](#fixtures): no real job data, no personal data, no tracking identifiers.

### Opt-in restricted sources

Some sites restrict automated access in their terms of service or `robots.txt`. A provider for such
a site may exist only as an **opt-in restricted source**, which must also follow these rules:

- It is **disabled by default**, and the user has to enable it explicitly.
- Before it runs, YaJob shows a clear warning that names the restriction and the risks: the site may
  block the user's IP or account, and using the provider breaches the site's terms.
- It never uses credentials, logged-in sessions or cookies.
- It makes no attempt to evade blocking: no user agent or IP rotation, no proxies, no CAPTCHA or
  challenge solving, no fingerprint spoofing.
- It uses conservative rate limits and backs off on `429`.

In code, a restricted provider sets `metadata.restriction` to `{ notice }`, the warning text. The
provider registry keeps it disabled unless the user names it in `ENABLED_JOB_SOURCES` (there is no
wildcard), and the CLI and dashboard show the notice before it runs.

Providers that are enabled by default must respect the site's terms of service and `robots.txt`.
LinkedIn is the first restricted source; see [docs/sources/linkedin.md](docs/sources/linkedin.md).

## Reporting bugs and proposing features

Use the [issue templates](https://github.com/KJulo/yajob/issues/new/choose). For security problems,
follow [SECURITY.md](SECURITY.md) instead of opening a public issue.

## License

YaJob is licensed under the [AGPL-3.0](LICENSE). By contributing, you agree that your contributions
are licensed under the same license.
