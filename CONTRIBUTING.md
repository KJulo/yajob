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

| Command          | What it does                        |
| ---------------- | ----------------------------------- |
| `pnpm lint`      | Lint every package                  |
| `pnpm lint:fix`  | Lint and auto-fix                   |
| `pnpm typecheck` | Type-check every package            |
| `pnpm build`     | Build every package                 |
| `pnpm format`    | Format the repository with Prettier |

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
offers and maps them to YaJob's common job offer format. Adding a source means implementing one
provider inside the discovery module, without touching the core.

The contract is still being built as part of the Job Discovery milestone, and this section will be
expanded with a step-by-step guide once it lands. Until then, open a
[new job source issue](https://github.com/KJulo/yajob/issues/new?template=new_job_source.yml) to
discuss it.

Every provider must follow these rules:

- Use official or public APIs first. Fall back to public pages only when no API exists.
- **Never** require the user's credentials or a logged-in session.
- Use conservative rate limits, and back off when the site answers `429 Too Many Requests`.
- Identify requests honestly: send a stable `User-Agent` such as
  `YaJob/<version> (+https://github.com/KJulo/yajob)`. Never impersonate a browser or rotate user
  agents.
- Respect the site's terms of service and `robots.txt`. The only exception is an
  [opt-in restricted source](#opt-in-restricted-sources).
- Include tests with recorded responses (fixtures), so parsers are tested without network access.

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

Providers that are enabled by default must respect the site's terms of service and `robots.txt`.
LinkedIn is the first restricted source; see [docs/sources/linkedin.md](docs/sources/linkedin.md).

## Reporting bugs and proposing features

Use the [issue templates](https://github.com/KJulo/yajob/issues/new/choose). For security problems,
follow [SECURITY.md](SECURITY.md) instead of opening a public issue.

## License

YaJob is licensed under the [AGPL-3.0](LICENSE). By contributing, you agree that your contributions
are licensed under the same license.
