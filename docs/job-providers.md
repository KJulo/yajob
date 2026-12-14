# Job providers

Job Discovery collects postings through **providers**, one per job source. This note describes
the contract every provider implements (YAJ-12) and how it maps onto the database. The
step-by-step guide to writing one is
[Adding a new job source](../CONTRIBUTING.md#adding-a-new-job-source) in CONTRIBUTING.md.

| Piece                                                              | Where                                                                                                        |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| `JobSource`, `NormalizedJob`, `SearchQuery`, metadata              | [`packages/shared/src/discovery/`](../packages/shared/src/discovery) (zod schemas plus inferred types)       |
| `JobProvider`, outcomes, errors, `consumeSearch`, `mergeJobDetail` | [`apps/api/src/modules/discovery/providers/`](../apps/api/src/modules/discovery/providers)                   |
| `JobProviderRegistry`, `@RegisterJobProvider()`                    | same folder, exported from the discovery module's `index.ts`                                                 |
| Source modules (one per source)                                    | [`apps/api/src/modules/discovery/sources/`](../apps/api/src/modules/discovery/sources), `JOB_SOURCE_MODULES` |
| Fake provider for tests                                            | [`apps/api/test/fake-job-provider.ts`](../apps/api/test/fake-job-provider.ts)                                |
| Research behind the choices (GetOnBrd, LinkedIn)                   | [`sources/getonbrd.md`](sources/getonbrd.md), [`sources/linkedin.md`](sources/linkedin.md)                   |

## The contract

```ts
type JobProvider = SinglePhaseJobProvider | TwoPhaseJobProvider;

interface SinglePhaseJobProvider {
  readonly metadata: JobSourceMetadata;
  search(query: SearchQuery, context: SearchContext): JobSearch<FullJob>;
}

interface TwoPhaseJobProvider {
  readonly metadata: JobSourceMetadata;
  search(query: SearchQuery, context: SearchContext): JobSearch; // may yield `listing` jobs
  fetchDetail(externalId: string, context: SearchContext): Promise<JobDetailResult>;
}

type JobSearch<TJob> = AsyncGenerator<TJob, SearchOutcome, undefined>;
type JobDetailResult = { status: 'found'; job: FullJob } | { status: 'gone' };
```

- **Normalized output only.** A provider yields `NormalizedJob`s; the core never sees a source's
  raw payload. Parsing is a provider-internal pure function, tested against fixtures. (The ticket
  sketched a public `normalize(raw)`; keeping it internal means the core needs no generic raw type
  and nothing source-specific crosses the boundary.)
- **Listing vs full.** `NormalizedJob.detailLevel` says whether a job is a `listing` (a search
  card; `fetchDetail` can add more, so a `null` may mean "not fetched yet") or `full` (built from a
  complete payload: a single-phase search result, a two-phase `fetchDetail` response, or the merged
  result of a listing and its detail). The types tie this to the provider kind: a single-phase
  provider can only yield `FullJob`s and has no `fetchDetail`; a two-phase provider must implement
  `fetchDetail`. `isTwoPhaseProvider()` tells them apart at runtime.
- **Detail fetches and merging.** The orchestrator calls `fetchDetail(externalId, context)` only for
  postings it has not stored yet (after dedup) or when re-checking a stored row, because requests
  are the scarce resource (LinkedIn needs ≥ 30 s between requests). `{ status: 'gone' }` is an
  authoritative "unpublished" signal (LinkedIn's `404`). Because `fetchDetail` is stateless and some
  detail endpoints omit listing-only fields (LinkedIn's `jobPosting/{id}` has no absolute date, so
  `published` is `null`), callers merge a `found` detail onto the listing or stored job with
  `mergeJobDetail(base, detail)`: populated fields from `detail` win, while `null` fields and empty
  lists (`locations`, `tags`) preserve existing values from `base`.
- **Errors.** Providers throw `JobProviderError` with a `kind`: `rate_limited`, `blocked`,
  `transient` or `fatal`, plus `retryAfterMs` when the source said. They never retry in a tight
  loop and never try to get around a block.

### Run completeness

A search is an async generator that **returns** a `SearchOutcome` when it stops:

```ts
type SearchOutcome =
  | { complete: true }
  | {
      complete: false;
      reason: 'budget' | 'rate_limited' | 'blocked' | 'aborted' | 'error';
      error: Error | null;
    };
```

The provider returns `SEARCH_COMPLETE` only after going through every result page, returns
`searchStopped('budget')` when its own request budget runs out, and throws on failures. Callers read
searches with `consumeSearch(search, onJob)`: it hands each job to `onJob` as it arrives and turns a
thrown error, an abort, or a missing outcome into a partial outcome, so the jobs seen before a
failure are kept and a buggy provider can never look complete.

The rule for the orchestrator (YAJ-16): **only a complete search may change anything about jobs it
did not yield.** A partial search may add and refresh the jobs it saw (`lastSeenAt`,
`lastMatchedAt`), but never ends a match or marks a job unpublished. `ScrapeRun.status` follows the
outcome: `succeeded` when the search was complete, `partial` when it was cut short, `failed`
when nothing could be fetched (see [Scrape runs](#scrape-runs)).

### Search query

`SearchQuery` is built from a search profile after the keyword engine (YAJ-13) expanded the
synonyms: `keywords` (one or more), `location` (free text or `null`), `workModes` (empty accepts
any) and `postedWithinDays`. Each provider declares in `metadata.serverFilters` which filters its
source applies on its side (`location`, `workMode`, `postedWithin`). The rest may be ignored: the
core filters the normalized jobs again anyway. For example LinkedIn's guest search ignores its
remote and seniority filters, so its provider declares `['location', 'postedWithin']`.

### Source metadata

| Field             | Purpose                                                                                                                                                  |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `source`          | Source id (see below).                                                                                                                                   |
| `displayName`     | Name shown to the user and used for attribution ("Get on Board").                                                                                        |
| `url`             | Home page of the source, linked next to its jobs to credit it (GetOnBrd ToS 7.1(a)). Each job's own `url` is the per-job credit and apply link.          |
| `restriction`     | `null`, or `{ notice }` for an [opt-in restricted source](../CONTRIBUTING.md#opt-in-restricted-sources). The CLI and dashboard show `notice` first.      |
| `serverFilters`   | Query filters the source applies on its side.                                                                                                            |
| `staleAfterHours` | Hide a job no run has seen for this long (GetOnBrd: `24`, from ToS 7.1(d)), or `null`. For the core and job queries, not the provider (not applied yet). |

### Source ids

`JobSource` is a **branded string** (`/^[a-z][a-z0-9-]{0,31}$/`), not a closed union of the
known sources. With a union, every new source would need an edit in `packages/shared`, which breaks
the "a new source is a new module, no core change" rule; `JobOffer.source` is already a plain string
for the same reason. The brand keeps arbitrary strings out (`jobSource('getonbrd')` or
`JobSourceSchema` create one). The list of sources that exist is the registry's content at runtime.

## Registry and enabling sources

Providers are Nest providers marked with `@RegisterJobProvider()` and listed in their source
module's `providers`. Nest has no multi-provider tokens, so the decorator is a discoverable one
(`DiscoveryService.createDecorator()`): when the app starts, `JobProviderRegistry` collects every
marked provider from every module. It lives in the discovery module, next to its future consumers
(the orchestrator, YAJ-16) and is exported from the module's `index.ts` for the CLI (YAJ-21/22).

`ENABLED_JOB_SOURCES` (comma-separated ids) decides which sources run:

- **Unset or empty:** every registered source except the opt-in restricted ones.
- **Set:** exactly the listed sources. Naming a restricted source is how the user opts in; there is
  no wildcard, so a restricted source is never enabled by accident.

`registry.sources()` lists every source with its metadata and `enabled` flag (what the CLI needs to
show restricted notices and how to enable a source), `registry.enabledProviders()` returns the
providers runs use, and `registry.resolve(id)` returns one provider or throws
`UnknownJobSourceError` / `JobSourceDisabledError`. The app refuses to start when two providers
claim one source, when a provider's metadata is invalid, or when `ENABLED_JOB_SOURCES` names a
source nobody registered. Enabling a restricted source also logs its notice as a warning at startup;
showing the warning before a run is the CLI's job.

## Scrape runs

`ScrapeRunService.scrape(searchProfileId, { sources?, signal?, overrides?, fetchDetails? })`, exported from the discovery
module, is the orchestrator the CLI and the scheduler call. For one search profile it:

1. validates the profile and builds the `SearchQuery` (include keywords expanded with
   `expandKeywords()`, the profile's location and work modes);
2. resolves the sources (the named ones through `registry.resolve()`, so unknown or disabled sources
   are rejected before anything runs, or every enabled source) and runs them **one after another**;
3. for each source, opens a `ScrapeRun`, reads the search with `consumeSearch()` and puts each job
   through contract validation and the profile's filters. For two-phase listings, include-keyword
   matching waits for the detail fetch; other available filters run first. Full detail is cached
   even when the merged job is rejected, and accepted jobs receive a `JobOfferMatch` unless
   overrides change the profile's effective include keywords, location or work modes (age-only or
   equivalent overrides still save matches). Deferring
   include matching can require a detail request for every eligible listing, including listings
   whose titles do not match; on rate-limited providers this can exhaust the request budget sooner;
4. closes the run with its status and metrics (see
   [data-model.md](data-model.md#scrape-runs)) and returns a summary per source.

Overrides replace include keywords, location, work modes or the posted-within age for this run only;
they apply to both the query and the filters. `fetchDetails` defaults to true; when false, two-phase
listings skip network detail fetches (so gone postings are not newly detected and never-detailed
listings filter on listing data only), while still applying previously stored full detail and
retaining the last confirmed unpublished state. Each result also counts stored cross-source
duplicates; this count includes only matched postings and is not persisted on `ScrapeRun`.

The core filters are the keyword matcher (YAJ-13), the work modes, the age (`postedWithinDays`) and,
when the source does not apply it on its side, the location (whole-token matches within the same place). A job whose
work mode, date or location is unknown is kept, and so is a remote job for the location filter:
YaJob never drops a job for data its source does not publish.

Failures stay where they happen. A job that fails validation, its detail fetch or its write counts
as an error of its run and the search goes on; a provider that throws or fails only fails its own
run, and the next source still runs. A rate limit or block on `fetchDetail()` stops detail fetches
for the rest of that run (matching listings are still stored). `fetchDetail()` answering `gone`
stores the posting with `unpublishedAt`; a later appearance in search triggers a detail recheck after 24 hours,
allowing it to become published again while limiting repeat requests. Aborting `signal` cuts the
current run short (`partial`, or `failed` if nothing was found) and skips the remaining sources.

The `inserted` and `updated` metrics count stored postings, including cached rejected and newly
gone postings; `gone` counts yielded listings confirmed or still known to be gone (within their
24-hour cooldown) and is persisted on the run.

Staleness (`staleAfterHours`) and ending matches after complete searches are not applied yet.

## Mapping to the database

How the orchestrator stores a `NormalizedJob` (schema in
[`apps/api/prisma/schema.prisma`](../apps/api/prisma/schema.prisma), decisions in
[`data-model.md`](data-model.md)):

| `NormalizedJob`                      | Database                                                                                                                                                |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `source`, `externalId`, `url`        | `JobOffer.source`, `externalId`, `url` (unique on `source` + `externalId`)                                                                              |
| `title`, `company.name/url`          | `JobOffer.title`, `company`, `companyUrl`                                                                                                               |
| `locationRaw`, `locations[]`         | `JobOffer.locationRaw`, one `JobOfferLocation` row per entry                                                                                            |
| `workMode`                           | `JobOffer.workMode` (same enum values)                                                                                                                  |
| `seniority.raw`                      | `JobOffer.seniority`                                                                                                                                    |
| `salary.raw/min/max/currency/period` | `JobOffer.salaryRaw`, `salaryMin`, `salaryMax`, `salaryCurrency`, `salaryPeriod`                                                                        |
| `description.html`                   | `JobOffer.description`                                                                                                                                  |
| `tags`                               | `JobOffer.tags` (JSON array)                                                                                                                            |
| `published.at/precision`             | `JobOffer.publishedAt`, `publishedAtPrecision` (same enum values)                                                                                       |
| `detailLevel`                        | `JobOffer.detailFetchedAt`: the run's clock when a `full` job is stored, kept when a `listing` refreshes the row, `null` while only a listing is stored |
| the run's clock                      | `firstSeenAt`, `lastSeenAt`; `JobOfferMatch.firstMatchedAt/lastMatchedAt`                                                                               |
| `fetchDetail` → `gone`               | `JobOffer.unpublishedAt`                                                                                                                                |

The `20261207172010_add_job_offer_detail_fetched_at` migration adds the detail-fetch timestamp. Not stored yet, as follow-ups when a feature needs them:
`seniority.level`, `employmentType` and `description.text`. A source that only gives plain text has
no description column yet; storing it escaped as HTML is the simplest stopgap.

## How each source maps

Proposals for the provider tickets (GetOnBrd YAJ-18, LinkedIn YAJ-20), reconciling the two
`NormalizedJob` drafts in the research notes:

| Field            | GetOnBrd (single-phase)                                                                                                   | LinkedIn guest pages (two-phase, restricted)                                                                                                                                                                  |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `externalId`     | job slug `id`                                                                                                             | numeric job id, as a string                                                                                                                                                                                   |
| `url`            | `links.public_url`                                                                                                        | rebuilt as `https://www.linkedin.com/jobs/view/{id}`                                                                                                                                                          |
| `detailLevel`    | `full` from search (expanded search has every field)                                                                      | `listing` from search, `full` from `fetchDetail` (merged with `mergeJobDetail` onto the listing or stored job)                                                                                                |
| `locationRaw`    | `null`                                                                                                                    | card location text                                                                                                                                                                                            |
| `locations`      | `location_cities` / `_regions` / `_tenants` → city / region / country entries (fallback `countries`, skipping `"Remote"`) | best effort from the text (country = last segment), or `[]`                                                                                                                                                   |
| `workMode`       | `remote_modality`: `no_remote` → `onsite`, `hybrid` → `hybrid`, `*_remote` → `remote`                                     | `null` (guests never see it; no guessing from titles)                                                                                                                                                         |
| `seniority`      | `raw` = seniority name; `no_experience` → `entry`, `junior`, `semi_senior` → `mid`, `senior`, `expert` → `lead`           | `raw` = "Seniority level" criterion; Internship / Entry level → `entry`, Associate → `junior`, Mid-Senior level → `senior`, Director → `lead`, Executive → `executive`, Not Applicable → `null` (detail only) |
| `employmentType` | `modality`: `full_time`, `part_time`, `freelance` → `contract`, `internship`                                              | "Employment type" criterion; Other / Volunteer → `null` (detail only)                                                                                                                                         |
| `salary`         | `raw: null`, `min_salary` / `max_salary`, `currency: null`, `period: null` (not in the JSON)                              | `raw` = salary text; amounts, currency and period only when unambiguous (`€` → `EUR`; `$` stays `null`)                                                                                                       |
| `description`    | `{ html: sections joined in page order, text: null }`                                                                     | `{ html, text }` from the description markup (detail only)                                                                                                                                                    |
| `tags`           | tag names                                                                                                                 | `[]`                                                                                                                                                                                                          |
| `published`      | `published_at` → `{ at, precision: 'instant' }`                                                                           | card `time[datetime]` → `{ at: midnight UTC, precision: 'day' }`; `fetchDetail` returns `null` (listing-only; preserved by `mergeJobDetail`)                                                                  |
| `fetchDetail`    | none (no public single-job endpoint)                                                                                      | `/jobs-guest/jobs/api/jobPosting/{id}`; `404` → `gone`                                                                                                                                                        |
| metadata         | `restriction: null`, `serverFilters: []`, `staleAfterHours: 24`                                                           | `restriction: { notice }`, `serverFilters: ['location', 'postedWithin']`, `staleAfterHours: null`                                                                                                             |

What the research drafts proposed and the contract dropped or changed:

Get on Board exposes a country-code filter, but `SearchQuery.location` is free text, not a
country code. Its provider therefore applies no optional server filters; the core applies them
after normalization. The API's remote filter also omits `remote_local` jobs.

- `workMode` + `remoteScope` (GetOnBrd) vs `workplaceType` with `unknown` (LinkedIn): one nullable
  `workMode`; `null` is "unknown". A remote job's `locations` hold the areas it is open to. Whether
  a remote job is open worldwide is not modeled yet (GetOnBrd `fully_remote` gives `[]`).
- Seniority scales (five vs six levels): one six-level scale plus the label in `raw`.
- `locations[]` vs `location.raw`: both, as `locations` and `locationRaw`.
- `descriptionHtml` vs `{ html, text }`: `description: { html, text } | null`, each part nullable.
- `postedAt: Date` vs a day-precision string: `published: { at: Date, precision } | null`, with
  the database's `instant` / `day` values.
- `raw` / `extra` payloads: dropped. Nothing source-specific is stored (see data-model.md), and a raw
  payload could carry personal data. Company website, logo and source id, `applicantCount`,
  `expiresAt`, `category`, `language` and `applyType` are dropped too, until a feature needs them.
- `fetchedAt`: the orchestrator owns the clock (`lastSeenAt`).
