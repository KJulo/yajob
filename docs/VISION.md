# YaJob — Vision & Scope

> Your own self-hosted job search headquarters.
> Clone it, run it, and own your job hunt: no accounts, no SaaS, no data leaving your machine
> unless you decide so.

## Problem

Job hunting means checking several job boards every day, searching the same keywords
over and over ("Fullstack Developer", "Frontend Developer", "Desarrollador Frontend"…),
losing track of which offers you already applied to, and manually rewriting your CV for
each application.

## Goals

YaJob is built around three services, delivered in this order:

### 1. Job Discovery

Collect every job offer matching your keywords from multiple job boards into a single,
deduplicated list.

- Search profiles: keyword groups with synonyms (EN/ES, accent- and hyphen-insensitive),
  include/exclude terms, location and remote filters.
- Pluggable sources. Initial sources: **GetOnBrd** (public API) and **LinkedIn** (public guest
  endpoints only, never with a logged-in session). Adding a new source means implementing
  one `JobProvider`, without touching the core.
- Deduplication within a source and across sources.
- Relevance scoring based on where keywords match (title vs description).

### 2. Application Tracker

Keep track of every job you applied to and where each process stands.

- Pipeline: `saved → applied → interviewing → offer | rejected | withdrawn`.
- Notes, dates, contacts and follow-up reminders per application.
- Works with offers found by Job Discovery or added manually (any URL).
- The CV version sent with each application is linked to it.

### 3. CV Tailoring (future)

Let **any AI agent** adapt your CV to the offer you are applying to.

- The CV is stored as structured data ([JSON Resume](https://jsonresume.org/) schema),
  with versions.
- YaJob exposes an **MCP server** (Model Context Protocol) with tools such as
  `list_jobs`, `get_job`, `get_cv`, `create_cv_version` and `track_application`. Any
  MCP-compatible agent (Claude, Codex, local agents, …) can read an offer and produce a
  tailored CV version.
- YaJob does not lock you to an AI provider: bring your own agent or API key, or use a local
  model.
- Export to PDF from templates.

## Principles

| Principle                    | What it means                                                                                                                            |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| **Self-hosted, not SaaS**    | Each person runs their own instance. There is no hosted offering, central server or sign-up.                                             |
| **Single user per instance** | No multi-tenancy. Authentication is optional and only needed when the instance is exposed beyond localhost.                              |
| **One command to run**       | `git clone` + `docker compose up` (or `pnpm install && pnpm dev`). Sensible defaults, zero external services required.                   |
| **Your data stays local**    | SQLite file by default and easy export (CSV/JSON). No telemetry.                                                                         |
| **Open source (AGPL-3.0)**   | Anyone can use, modify and self-host it. Anyone who offers a modified version as a network service must publish its source.              |
| **Extensible**               | New job sources, CV templates and agent integrations plug in through documented contracts.                                               |
| **Respectful scraping**      | Conservative rate limits, official/public APIs first, no logged-in scraping. Users are responsible for complying with each site's terms. |

## Non-goals

- A hosted/SaaS version, user accounts or multi-tenant features.
- Auto-applying to jobs on the user's behalf.
- Scraping that requires the user's credentials (e.g. a logged-in LinkedIn session).
- Bundling or reselling an AI model.

## Architecture overview

A **modular monolith**: one backend process with one module per service. This keeps
self-hosting trivial (one container, one database file) while keeping clean boundaries
between services.

```
apps/
  api/        NestJS: REST API + CLI (nest-commander) + MCP server
    modules/
      discovery/      Job Discovery: providers, keyword engine, dedup, scrape runs
      applications/   Application Tracker
      cv/             CV storage & versions (future)
      mcp/            MCP server exposing the services to agents (future)
  web/        Next.js dashboard
packages/
  shared/     Shared types, zod schemas and oRPC contracts
```

- **Stack:** TypeScript (strict) everywhere, NestJS, Next.js, Prisma, SQLite (Postgres optional),
  pnpm workspaces.
- Services talk to each other only through their module's public service API. They never read
  another module's tables directly. A lint rule enforces these boundaries, and modules can react
  to each other through in-process events.
- **API layer:** contract-first with [oRPC](https://orpc.unnoq.com/). Contracts and zod schemas live
  in `packages/shared`. From the same contracts, the backend serves a versioned REST API
  (`/api/v1`) with an OpenAPI spec, and the web app gets a fully typed client. The OpenAPI spec is
  a public contract: breaking it must be a deliberate, versioned change.
- The CLI and the MCP server call the module services in-process, without going through HTTP.

## Clients and remote access (future)

The API is designed so other clients can connect to your own instance, for example a native
mobile app (Swift/Kotlin clients generated from the OpenAPI spec, or the typed oRPC client in
React Native).

- **Localhost by default.** The server listens on `127.0.0.1` unless you opt in to your network
  (`HOST` setting or device pairing).
- **Device pairing by QR code.** The dashboard (or `yajob pair`) shows a QR code with the server
  address and a one-time code. The device exchanges it for its own token, and paired devices can
  be listed and revoked at any time. No accounts, no passwords.
- **Local networks only by default.** Only localhost, private LAN and Tailscale addresses are
  accepted unless you explicitly allow public ones.
- **Away from home:** use a private network such as [Tailscale](https://tailscale.com/) or your own
  tunnel. YaJob will never run a central relay. A self-hostable, end-to-end encrypted, opt-in relay
  may be considered later.

## Roadmap

| Phase                      | Deliverable                                                                              | Interface                                     |
| -------------------------- | ---------------------------------------------------------------------------------------- | --------------------------------------------- |
| **0. Foundations**         | Monorepo, strict TS, DB, config, testing, OSS repo setup (LICENSE, README, CONTRIBUTING) | —                                             |
| **1. Job Discovery MVP**   | GetOnBrd + LinkedIn providers, keyword engine, dedup                                     | CLI: `yajob scrape / list / export / profile` |
| **2. Application Tracker** | Application pipeline, notes, reminders                                                   | CLI + REST API                                |
| **3. Web dashboard**       | Browse jobs, manage applications                                                         | Next.js (from the existing React template)    |
| **4. Self-hosting polish** | Docker Compose, scheduled scrapes, notifications, setup guide                            | —                                             |
| **5. CV Tailoring**        | JSON Resume storage, versions, MCP server, PDF export                                    | MCP + web                                     |

## Success criteria (v1)

- A new user goes from `git clone` to seeing real job offers in under 5 minutes.
- One command fetches offers from all configured sources, deduplicated and filtered by profile.
- Every application can be tracked from "saved" to final outcome.
