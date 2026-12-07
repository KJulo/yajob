# Source: GetOnBrd (Get on Board)

Research notes for the GetOnBrd job provider (YAJ-17). They feed the `JobProvider` contract and
the `NormalizedJob` shape (YAJ-12).

- **Researched on:** 2026-12-03, against the production API.
- **Official reference:** <https://www.getonbrd.com/api-doc.html> (Scalar UI over an OpenAPI 3.0
  spec at `https://www.getonbrd.com/doc/openapi.yaml`, version tag `2026-11-20-public-api-terms`).
- **Terms:** [Terms and Conditions, Section 7.1 "Use of the public API"](https://www.getonbrd.com/about/tos#public-api-use)
  and the [plain-language guide](https://www.getonbrd.com/help/how-can-i-use-get-on-board-public-api-to-show-jobs-on-my-site).
- **Fixtures:** [`fixtures/getonbrd/`](fixtures/getonbrd/README.md), captured from the sandbox
  (fake data) on 2026-12-07. No real job data is committed.

## TL;DR

- Public, free, **no API key**, no sign-up. JSON:API-like payloads (`data` / `attributes` /
  `links` / `meta`).
- Main endpoint for us: `GET /api/v0/search/jobs?query=<keyword>`, server-side full-text search
  over published jobs, 120 results per page max.
- Rate limit (documented in the help guide, not in the API): **20 requests every 5 seconds per IP**.
  No rate-limit headers are sent, so the provider has to throttle itself.
- A self-hosted, free, single-user tool like YaJob is allowed **if** it follows Section 7.1:
  show "Get on Board" with a link to each job, send applicants to GetOnBrd, show job data
  unchanged, refresh at least every 24 hours and drop unpublished jobs, and never resell, re-share
  or train models on the data.
- GetOnBrd fills almost every `NormalizedJob` field. Gaps: salary currency and period are not in
  the JSON (the job feed prints `USD/month`, but that is unconfirmed for every job), no expiry date
  or last-updated date, and no per-job street-level location.

## Terms of use

Section 7.1 applies to anyone who calls the public API, whether or not they have an account. It
grants a free, revocable license to fetch the public data and show it in your own product, without
asking for permission, under these conditions (summarized; the ToS text is binding):

| Clause | Condition                                                                                                                     | Impact on YaJob                                                                                                                          |
| ------ | ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| (a)    | Show "Get on Board" as the source next to each job, company profile or statistic, linking to its page (`links.public_url`).   | The UI, CLI output and exports must show the source and the job URL. Provider metadata should carry an attribution label and URL.        |
| (b)    | Send applicants to the job page on GetOnBrd. Don't collect applications, CVs or contact details for these jobs.               | Fine: YaJob never auto-applies. "Apply" must open `public_url`.                                                                          |
| (c)    | Show title, company, salary, location and conditions unchanged. Own analysis (including AI) is OK if labelled and kept apart. | Store and display the original fields. Relevance scores and AI summaries/CV tailoring output must be clearly YaJob's own.                |
| (d)    | Refresh at least every 24 hours. Remove a job within 24 hours once the API stops returning it.                                | Scheduled scrapes and a staleness rule are a compliance requirement, not just a feature. See step 5 of the fetch strategy.               |
| (e)    | Don't sell, license or hand over the data to third parties as a dataset, bulk export or feed.                                 | The user's own CSV/JSON export is for personal use. YaJob must not publish feeds or shared exports of GetOnBrd jobs.                     |
| (f)    | Don't train or fine-tune ML models with it.                                                                                   | Never use stored jobs as training data. Sending one job to the user's AI agent for CV tailoring is not training (see open questions).    |
| (g)    | Respect rate limits and error responses. Don't spread requests across IPs or identities.                                      | Client-side throttle, back off on `429`, no proxy rotation.                                                                              |
| (h)    | Don't use it to identify, profile or contact professionals.                                                                   | Not applicable: the public API has no candidate data.                                                                                    |
| (i)    | Don't suggest GetOnBrd endorses you. Use the name only for attribution.                                                       | Docs and UI must not imply a partnership.                                                                                                |
| (j)    | Don't show the data in a product that charges job seekers or viewers.                                                         | YaJob is free and AGPL with no hosted version, so it complies. A fork that charges users would not, and the provider docs should say so. |

Each self-hosted instance is its own "API User" and accepts these terms by calling the API. Other
uses or exceptions (higher rate limits, other attribution formats) need written agreement from
`info@getonbrd.com`.

`robots.txt` allows `/` for generic user agents (`Content-Signal: search=yes,ai-train=no,use=reference`)
and blocks AI training crawlers. It is about crawling the website, not the API, but it is
consistent with clause (f).

## Authentication

None for the public endpoints. The private endpoints (company jobs, applications, processes,
professionals, webhooks) need `Authorization: Bearer <company_api_key>`, which only companies with
a paid plan get. They are not useful for job discovery and YaJob must not use them. An
unauthenticated call to a private endpoint returns `401`:

```json
{ "message": "(Status 401) Unauthorized access.", "code": "unauthorized" }
```

Note that there is **no public "get one job by id" endpoint**: `GET /api/v0/jobs/{id}` is private.
To refresh a single job you have to find it again through search, its category, its company or its
tag.

A sandbox with fake data exists at `https://sandbox.getonbrd.dev/api/v0/` (same paths). The
[fixtures](fixtures/getonbrd/README.md) come from it.

## Conventions

- **Base URL:** `https://www.getonbrd.com/api/v0/`
- **Envelope:** `{ "data": [...], "meta": { "page", "per_page", "total_pages" } }`. Each resource
  is `{ id, type, attributes, links? }`. Relationships are `{ "data": { id, type } }` (or an array).
- **Pagination:** `page` (from 1) and `per_page` (default and max 120; larger values are silently
  capped to 120). `meta.total_pages` is returned; there is no total item count. A page past the end
  returns `200` with `data: []` ([fixture](fixtures/getonbrd/search-jobs-page-out-of-range.json)).
- **Expansion:** relationships are collapsed to `{ id, type }` unless you pass `expand[]=<name>`
  (repeatable). The spec's examples use a JSON-array string (`expand=["company","tags"]`), which
  also worked for `company` and `tags`; `expand[]` is the documented form and the one we tested
  with every relation.
- **Localization:** `lang=en|es|pt` (or `Accept-Language`) only localizes reference data such as
  category names. Job text stays in the language it was written in (mostly Spanish). Some reference
  names are not translated even with `lang=en` (`Sin experiencia`, `Práctica/Internship`,
  `Centroamérica`).
- **Timestamps:** `published_at` is Unix epoch **seconds** (UTC).
- **IDs:** jobs, companies, categories, tags, regions and tenants use **slugs**. Seniority, modality
  and city use numeric IDs. Collapsed relationships use different ID types than expanded ones (see
  limitations).
- **Rich text:** job sections are HTML strings (`<div>`, `<ul><li>`, `<strong>`…).

## Endpoints

All public endpoints are `GET`. Examples were run against production on 2026-12-03 with
`User-Agent: yajob-research/0.0 (+https://github.com/KJulo/yajob)`. The linked fixtures were
captured from the sandbox with the same requests (sometimes with a different query or slug, listed
in the [fixtures README](fixtures/getonbrd/README.md)).

### Job search: `GET /search/jobs` (primary)

```sh
curl -g "https://www.getonbrd.com/api/v0/search/jobs?query=frontend&per_page=5&lang=en\
&expand[]=company&expand[]=tags&expand[]=seniority&expand[]=modality\
&expand[]=location_cities&expand[]=location_regions&expand[]=location_tenants"
```

| Parameter                  | Notes                                                                                                                 |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `query`                    | Full-text search over title and description (and apparently tag keywords). See "Search behavior" below.               |
| `remote`                   | `true` returns only `fully_remote` jobs. `remote_local` jobs (remote, restricted to some countries) are **excluded**. |
| `country_code`             | Two-letter code, for example `cl`. Includes jobs located in that country **and** remote jobs open to it.              |
| `companies`                | Company slugs (the spec shows a JSON array string, for example `["acme"]`). Not tested.                               |
| `featured`                 | `true` for featured jobs. Not tested.                                                                                 |
| `board_host`               | Only for white-label boards. Not relevant.                                                                            |
| `expand[]`                 | `company`, `tags`, `seniority`, `modality`, `location_cities`, `location_regions`, `location_tenants`.                |
| `page`, `per_page`, `lang` | See conventions.                                                                                                      |

At least one of `query`, `companies`, `featured`, `remote`, `country_code` or `board_host` is
required, otherwise the API returns `422`
([fixture](fixtures/getonbrd/search-jobs-missing-filter.422.json)):

```json
{
  "message": "One of query, companies, featured, remote, country_code, board_host parameters is required",
  "code": "unprocessable_content"
}
```

Results came back newest first in our samples.

Fixtures: [collapsed](fixtures/getonbrd/search-jobs.json),
[expanded](fixtures/getonbrd/search-jobs-expanded.json).

#### Search behavior (observed)

These matter for the keyword engine (search profiles with synonyms):

| Query                     | Results | Observation                                                                        |
| ------------------------- | ------: | ---------------------------------------------------------------------------------- |
| `frontend`                |      43 |                                                                                    |
| `front-end`               |      19 | Only ~10 overlap with `frontend`: **hyphenation matters**, so send both variants.  |
| `diseñador` / `disenador` |   9 / 9 | Same results: **accent-insensitive**.                                              |
| `desarrolladora`          |       0 | **No stemming** or gender folding, even though many titles say `Desarrollador/a`.  |
| `desarrollador frontend`  |     ~25 | Multi-word queries narrow the result set (AND-like), compared to `frontend` alone. |
| `developer`               |      66 | Fits in one page of 120.                                                           |

Conclusion: the provider should run one query per keyword variant, merge by job `id`, and let
YaJob's own keyword engine do the final matching and scoring on title and description.

### Jobs by category: `GET /categories/{category_id}/jobs`

```sh
curl -g "https://www.getonbrd.com/api/v0/categories/programming/jobs?per_page=3&lang=en&expand[]=company"
```

Same job shape as search. Accepts `page`, `per_page`, `expand[]` and `lang` (all tested), and
`country_code` (documented, not tested).
`programming` had 95 pages of 3 (about 285 jobs). Results are not strictly ordered by
`published_at` (featured jobs seem to come first). Useful as a "browse a whole category" mode.

### Categories: `GET /categories`

```sh
curl "https://www.getonbrd.com/api/v0/categories?lang=en"
```

18 categories in production, one page. `id` is a slug (`programming`, `design-ux`,
`mobile-developer`, `data-science-analytics`, `sysadmin-devops-qa`, …), `attributes.name` is
localized.
[Fixture](fixtures/getonbrd/categories.json).

### Companies: `GET /companies`, `GET /companies/{id}`, `GET /companies/{id}/jobs`

```sh
curl "https://www.getonbrd.com/api/v0/companies/<company-slug>?lang=en"
```

Company attributes: `name`, `description`, `long_description` (HTML), `projects`, `benefits`,
`web`, `twitter`, `github`, `facebook`, `angellist`, `country` (ISO code), `response_time_in_days`,
`logo`. The same object is embedded in a job with `expand[]=company`, so the detail call is rarely
needed. `GET /companies` lists every company (5,838 pages of 3), not only hiring ones, so it is not
useful for discovery. [Fixture](fixtures/getonbrd/company.json).

### Tags: `GET /tags`, `GET /tags/{id}`, `GET /tags/{tag_id}/jobs`

```sh
curl "https://www.getonbrd.com/api/v0/tags?per_page=5&lang=en"
curl "https://www.getonbrd.com/api/v0/tags/react/jobs?per_page=2&lang=en"
```

Tags have a slug `id`, a `name` and `keywords` (comma-separated aliases, for example
`ruby-on-rails` → `RoR, Rails, …`). There are thousands of tags (1,078 pages of 5). The `keywords`
could seed synonyms in the keyword engine. [Fixture](fixtures/getonbrd/tags.json).

### Reference data

| Endpoint                                                   | Content                                                                                                                |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `GET /seniorities`                                         | `1` no_experience, `2` junior, `3` semi_senior, `4` senior, `5` expert ([fixture](fixtures/getonbrd/seniorities.json)) |
| `GET /modalities`                                          | `1` full_time, `2` part_time, `3` freelance, `4` internship ([fixture](fixtures/getonbrd/modalities.json))             |
| `GET /perks`                                               | Perk slugs used in `perks` (for example `flexible_hours`, `health_coverage`) with descriptions.                        |
| `GET /countries`                                           | Countries (slugs) used by `location_tenants`.                                                                          |
| `GET /regions`                                             | Regions (for example `central_america`) used by `location_regions`.                                                    |
| `GET /cities`                                              | Cities (numeric IDs) used by `location_cities`.                                                                        |
| `GET /industries`, `GET /headcounts`, `GET /insights/{id}` | Not needed for discovery.                                                                                              |

`locale_key` is the stable value to map on; `name` is localized and not always translated. The IDs
above are production's; the sandbox fixtures use other numeric IDs with the same `locale_key`s.

### Job feed: `GET https://www.getonbrd.com/jobs/feed.xml`

Not under `/api/v0`, but Section 7.1 counts it as part of the public API. It returns **every
published job in one XML document** (979 jobs, about 2.7 MB, on 2026-12-03). Each `<job>` has
`title`, `date` (`2026-04-15 20:00:39 UTC`), `referencenumber` and `id` (the same slug as the API),
`url`, `company`, `company_url`, `company_logo_url`, `country`, `city` and `region` (on-site jobs),
`salary` (for example `1500 - 1800 USD/month`, present on 388 of 979 jobs), `jobtype`, `category`,
`experience` (seniority label), `expire` (`30/05/2026`), `description`, `content` and
`working_hours`. The counts are production's; the example values come from the sandbox.
[Excerpt fixture](fixtures/getonbrd/feed.xml) (first two jobs of the sandbox feed).

The feed is the only place that prints a **salary currency and period** and an **expiry date**.
Whether its `USD/month` holds for every job (including jobs paid in local currency) is not
confirmed; see open questions. It has no tags and no remote modality.

## Job fields

Attributes of a job from `/search/jobs` (and the other job lists):

| Field                                                       | Type                      | Notes                                                                                                           |
| ----------------------------------------------------------- | ------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `id`                                                        | string                    | Slug, for example `react-js-engineer-techcom-remote`. Reposts get a new suffix (`-dbdc`, `-396d`).              |
| `title`                                                     | string                    |                                                                                                                 |
| `description` + `description_headline`                      | HTML, string \| null      | Usually the requirements ("Requisitos").                                                                        |
| `functions` + `functions_headline`                          | HTML, string \| null      | Responsibilities.                                                                                               |
| `desirable` + `desirable_headline`                          | HTML, string \| null      | Nice-to-have.                                                                                                   |
| `benefits` + `benefits_headline`                            | HTML, string \| null      | Conditions and benefits. Headlines can also be `""`.                                                            |
| `projects`                                                  | HTML                      | About the company or project.                                                                                   |
| `remote`                                                    | boolean                   | `true` for `remote_local` and `fully_remote`.                                                                   |
| `remote_modality`                                           | enum                      | `no_remote`, `hybrid`, `temporarily_remote`, `remote_local`, `fully_remote`.                                    |
| `remote_zone`                                               | null (always, in samples) | Use `location_regions` / `location_tenants` instead.                                                            |
| `countries`                                                 | string[]                  | Country names, or `["Remote"]` for remote jobs.                                                                 |
| `location_cities` / `location_tenants` / `location_regions` | relationships             | On-site cities; countries and regions a remote job is open to. Expand to get names.                             |
| `lang`                                                      | string                    | `es`, `en`, `pt` or `lang_not_specified`.                                                                       |
| `category_name`                                             | string                    | Localized category name, not the slug.                                                                          |
| `seniority`, `modality`                                     | relationships             | Expand to get `name` and `locale_key`.                                                                          |
| `tags`                                                      | relationship[]            | Expand to get the slug and `name`.                                                                              |
| `company`                                                   | relationship              | Expand to get the company object.                                                                               |
| `perks`                                                     | string[]                  | Perk slugs.                                                                                                     |
| `min_salary`, `max_salary`                                  | integer \| null           | No currency or period in the JSON (the feed prints `USD/month`; unconfirmed). `null` when the salary is hidden. |
| `published_at`                                              | integer                   | Epoch seconds.                                                                                                  |
| `applications_count`                                        | integer                   | Number of applicants.                                                                                           |
| `response_time_in_days`                                     | `{ min, max }`            | Company's typical response time; values can be `null`.                                                          |
| `links.public_url`                                          | string                    | Canonical job page. **Required** for attribution and applying.                                                  |

## Proposed `NormalizedJob` and mapping

> [!NOTE]
> The contract has landed (YAJ-12): see [`../job-providers.md`](../job-providers.md) for the final
> `NormalizedJob` and how GetOnBrd maps to it. The draft below is kept as research history.

`NormalizedJob` did not exist yet when this was written (YAJ-12). This is a proposal based on what GetOnBrd offers,
written so that LinkedIn and later sources can fill the same shape. Optional fields are `null` when
a source cannot fill them.

```ts
import type { JobSource } from '@yajob/shared';

interface NormalizedJob {
  source: JobSource; // provider key, e.g. "getonbrd"
  sourceId: string; // stable id within the source
  url: string; // canonical job page (also where users apply)
  title: string;
  company: {
    name: string;
    sourceId: string | null;
    url: string | null; // company page on the source
    website: string | null;
    logoUrl: string | null;
  };
  workMode: 'onsite' | 'hybrid' | 'remote' | null;
  // Where the job is, or who a remote job is open to. Each entry fills one level or more.
  locations: { city: string | null; region: string | null; country: string | null }[];
  remoteScope: 'worldwide' | 'restricted' | null; // remote jobs only
  seniority: 'entry' | 'junior' | 'mid' | 'senior' | 'lead' | null;
  seniorityRaw: string | null; // source label, for display
  employmentType: 'full_time' | 'part_time' | 'contract' | 'internship' | null;
  salary: {
    min: number | null; // amounts as published by the source
    max: number | null;
    currency: string | null; // ISO 4217; null when the source does not state it
    period: 'hour' | 'month' | 'year' | null; // null when the source does not state it
    gross: boolean | null;
  } | null;
  tags: string[];
  category: string | null;
  language: string | null; // ISO 639-1 of the posting text
  descriptionHtml: string; // as provided by the source
  postedAt: Date;
  expiresAt: Date | null;
  applicantCount: number | null;
  raw: unknown; // original payload, kept for debugging and re-mapping
}
```

`JobSource` is the provider key union already exported by `packages/shared`.

The provider also needs **provider-level metadata** for attribution (ToS 7.1(a)), for example
`{ key: "getonbrd", displayName: "Get on Board", attributionUrl: "https://www.getonbrd.com" }`.

### Mapping

Empty strings in optional source fields (`company.web`, `*_headline`, `long_description`, …)
normalize to `null`.

| `NormalizedJob` field | GetOnBrd source                                                                                                                                                                                                                                                                                                          | Notes                                                                                                                                                                                                                     |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `source`              | constant `"getonbrd"`                                                                                                                                                                                                                                                                                                    |                                                                                                                                                                                                                           |
| `sourceId`            | `id`                                                                                                                                                                                                                                                                                                                     | Slug. See open questions on stability.                                                                                                                                                                                    |
| `url`                 | `links.public_url`                                                                                                                                                                                                                                                                                                       | Keep as is.                                                                                                                                                                                                               |
| `title`               | `title`                                                                                                                                                                                                                                                                                                                  | Unchanged (ToS 7.1(c)).                                                                                                                                                                                                   |
| `company.name`        | `company.data.attributes.name` (needs `expand[]=company`)                                                                                                                                                                                                                                                                |                                                                                                                                                                                                                           |
| `company.sourceId`    | `company.data.id` (slug when expanded)                                                                                                                                                                                                                                                                                   | Collapsed form gives a numeric id instead.                                                                                                                                                                                |
| `company.url`         | `https://www.getonbrd.com/companies/{company.data.id}`                                                                                                                                                                                                                                                                   | Built, not returned by the JSON API. Matches the feed's `company_url` in our samples (for example `parrotbot` in the fixtures).                                                                                           |
| `company.website`     | `company.data.attributes.web`                                                                                                                                                                                                                                                                                            | Can be `""`, which becomes `null`.                                                                                                                                                                                        |
| `company.logoUrl`     | `company.data.attributes.logo`                                                                                                                                                                                                                                                                                           |                                                                                                                                                                                                                           |
| `workMode`            | `remote_modality`: `no_remote` → `onsite`, `hybrid` → `hybrid`, `temporarily_remote` → `remote`, `remote_local` → `remote`, `fully_remote` → `remote`                                                                                                                                                                    | `temporarily_remote` was not seen in samples; mapping it to `remote` is a judgment call.                                                                                                                                  |
| `locations`           | `location_cities[]` → `{ city: name, region: null, country }`. `location_regions[]` → `{ city: null, region: name, country: null }`. `location_tenants[]` → `{ city: null, region: null, country: name }`. Fallback when all three are empty: `countries[]` → `{ city: null, region: null, country }` (skip `"Remote"`). | Needs the `location_*` expansions. `region` keeps the scope of remote jobs open to a whole region (for example `south_america` in the fixtures, `central_america` in production). Region names are not always translated. |
| `remoteScope`         | `fully_remote` → `worldwide`, `remote_local` → `restricted`, else `null`                                                                                                                                                                                                                                                 |                                                                                                                                                                                                                           |
| `seniority`           | `seniority.locale_key`: `no_experience` → `entry`, `junior` → `junior`, `semi_senior` → `mid`, `senior` → `senior`, `expert` → `lead`                                                                                                                                                                                    | `expert` → `lead` is approximate.                                                                                                                                                                                         |
| `seniorityRaw`        | `seniority.attributes.name`                                                                                                                                                                                                                                                                                              |                                                                                                                                                                                                                           |
| `employmentType`      | `modality.locale_key`: `full_time`, `part_time`, `freelance` → `contract`, `internship`                                                                                                                                                                                                                                  |                                                                                                                                                                                                                           |
| `salary`              | `min` ← `min_salary`, `max` ← `max_salary`, unchanged. `currency: null`, `period: null`, `gross: null`. `null` when both amounts are `null`.                                                                                                                                                                             | **Currency and period are not in the JSON.** The feed prints `USD/month`, but that is unconfirmed for every job, so they stay unknown until confirmed (open question 3). Gross vs net is unknown.                         |
| `tags`                | `tags.data[].attributes.name` (needs `expand[]=tags`)                                                                                                                                                                                                                                                                    | Slugs (`tags.data[].id`) are better for matching; names for display.                                                                                                                                                      |
| `category`            | `category_name`                                                                                                                                                                                                                                                                                                          | Localized name; the slug is not on the job.                                                                                                                                                                               |
| `language`            | `lang`, with `lang_not_specified` → `null`                                                                                                                                                                                                                                                                               |                                                                                                                                                                                                                           |
| `descriptionHtml`     | Concatenate the non-empty sections in page order, each with its headline: `description`, `functions`, `desirable`, `benefits`, `projects`                                                                                                                                                                                | Keep the raw sections in `raw` too, since ToS 7.1(c) asks to show conditions unchanged.                                                                                                                                   |
| `postedAt`            | `new Date(published_at * 1000)`                                                                                                                                                                                                                                                                                          | Unclear whether it changes on republish.                                                                                                                                                                                  |
| `expiresAt`           | **Not available** in the JSON API (`null`). The feed has `expire` (`dd/mm/yyyy`).                                                                                                                                                                                                                                        |                                                                                                                                                                                                                           |
| `applicantCount`      | `applications_count`                                                                                                                                                                                                                                                                                                     |                                                                                                                                                                                                                           |
| `raw`                 | The whole job resource                                                                                                                                                                                                                                                                                                   |                                                                                                                                                                                                                           |

### Fields GetOnBrd cannot fill

- `salary.currency` and `salary.period`: not in the JSON. The feed prints `USD/month`, but until
  that is confirmed for every job they stay `null`.
- `salary.gross`: unknown.
- `expiresAt`: only in the feed.
- An "updated at" date: none anywhere.
- Street address or precise location: only city, country and region.
- Category slug on the job: only the localized `category_name`.

### Example

Input: job `react-js-engineer-techcom-remote` from
[`search-jobs-expanded.json`](fixtures/getonbrd/search-jobs-expanded.json) (sandbox data,
abridged):

```json
{
  "id": "react-js-engineer-techcom-remote",
  "type": "job",
  "attributes": {
    "title": "React/JS Engineer",
    "description_headline": "Description",
    "description": "<p>Familiarity with operating systems, such as Windows, Linux, or macOS. …</p>",
    "remote": true,
    "remote_modality": "remote_local",
    "countries": ["Remote"],
    "lang": "lang_not_specified",
    "category_name": "Programming",
    "min_salary": 2000,
    "max_salary": 2600,
    "published_at": 1774209639,
    "applications_count": 0,
    "location_regions": {
      "data": [
        { "id": "south_america", "type": "region", "attributes": { "name": "South America" } }
      ]
    },
    "location_tenants": { "data": [] },
    "location_cities": { "data": [] },
    "seniority": {
      "data": {
        "id": "758591768",
        "type": "seniority",
        "attributes": { "name": "Senior", "locale_key": "senior" }
      }
    },
    "modality": {
      "data": {
        "id": "712213898",
        "type": "modality",
        "attributes": { "name": "Full time", "locale_key": "full_time" }
      }
    },
    "tags": {
      "data": [
        { "id": "agile", "type": "tag", "attributes": { "name": "Agile", "keywords": null } },
        { "id": "linux", "type": "tag", "attributes": { "name": "Linux", "keywords": null } }
      ]
    },
    "company": {
      "data": {
        "id": "techcom",
        "type": "company",
        "attributes": {
          "name": "Techcom",
          "web": "https://www.techcom.com",
          "logo": "https://getonbrd-staging.s3.amazonaws.com/uploads/users/logo/646281259/techcom.png"
        }
      }
    }
  },
  "links": {
    "public_url": "https://sandbox.getonbrd.dev/jobs/react-js-engineer-techcom-remote"
  }
}
```

Output (`company.url` is built on the sandbox host here; production builds it on
`www.getonbrd.com`):

```json
{
  "source": "getonbrd",
  "sourceId": "react-js-engineer-techcom-remote",
  "url": "https://sandbox.getonbrd.dev/jobs/react-js-engineer-techcom-remote",
  "title": "React/JS Engineer",
  "company": {
    "name": "Techcom",
    "sourceId": "techcom",
    "url": "https://sandbox.getonbrd.dev/companies/techcom",
    "website": "https://www.techcom.com",
    "logoUrl": "https://getonbrd-staging.s3.amazonaws.com/uploads/users/logo/646281259/techcom.png"
  },
  "workMode": "remote",
  "locations": [{ "city": null, "region": "South America", "country": null }],
  "remoteScope": "restricted",
  "seniority": "senior",
  "seniorityRaw": "Senior",
  "employmentType": "full_time",
  "salary": { "min": 2000, "max": 2600, "currency": null, "period": null, "gross": null },
  "tags": ["Agile", "Linux"],
  "category": "Programming",
  "language": null,
  "descriptionHtml": "<h3>Description</h3><p>Familiarity with operating systems, such as Windows, Linux, or macOS. …</p>…",
  "postedAt": "2026-03-22T20:00:39.000Z",
  "expiresAt": null,
  "applicantCount": 0,
  "raw": { "…": "original job resource" }
}
```

## Recommended fetch strategy

1. For each keyword variant in the search profile, call
   `/search/jobs?query=<variant>&per_page=120&lang=en` with the `company`, `tags`, `seniority`,
   `modality` and `location_*` expansions. Follow `page` until `page >= meta.total_pages`. Most
   keywords fit in one page.
2. Pass `country_code` when the profile targets one country. Do **not** rely on `remote=true` for
   "remote", because it drops `remote_local` jobs; filter on `remote_modality` locally instead.
3. Merge results by `id` (several variants return the same job) and hand them to the keyword
   engine for matching and scoring.
4. Throttle to well under 20 requests per 5 seconds (for example one request every 500 ms), send an
   honest `User-Agent` such as `YaJob/<version> (+https://github.com/KJulo/yajob)`, and on `429`
   back off (honor `Retry-After` if present) and stop the run rather than retry in a tight loop.
5. Refresh at least every 24 hours (ToS 7.1(d)), and handle removals as described below.

### Tracking removals

A job missing from a search-profile refresh is **not** proof that it was unpublished. It can drop
out because the company edited it (new title, new slug, see open question 1), because the user
changed the profile's keywords, or because the run was partial (a `429`, a timeout, a failed page).
So the provider keeps two things apart:

- **Query membership:** which profile runs returned the job. It drives "new" and "no longer
  matches" in the UI, and nothing else.
- **Publication state:** whether GetOnBrd still publishes the job. Track a `lastSeenPublishedAt`
  timestamp, updated whenever any successful request (a search page, a category or company job
  list, or the feed) returns the job.

Rules:

1. Mark a job unpublished only from an **authoritative signal**. There is no public single-job
   endpoint, so the best one is a complete, successful fetch of `/jobs/feed.xml` (which lists
   every published job) that does not contain the job's `id`.
2. Otherwise use a **staleness TTL of 24 hours**: when `lastSeenPublishedAt` is older than 24 hours,
   hide the job (ToS 7.1(d) asks for refreshes at least every 24 hours and removal within 24 hours
   of unpublishing, so data not re-confirmed within that window cannot be shown as current). Hiding
   is reversible: if a later run returns the job, it becomes visible again.
3. **Never mark jobs removed from a partial or failed run.** If any page of a run fails, the run
   hits a `429`, or it stops early, it may add and refresh the jobs it did see, but it must not
   change membership or publication state for the jobs it did not see.
4. Leaving a profile's results (membership) never hides a job by itself; only rules 1 and 2 do.

Alternative worth keeping in mind: **one request to `/jobs/feed.xml`** returns the whole board
(about 1,000 jobs) with currency and expiry dates, and YaJob could match keywords locally. It needs
an XML parser, lacks tags and remote modality, and is 2.7 MB per fetch. It could be a fallback or a
cheap way to detect unpublished jobs.

## Rate limits and observations

- Documented limit: **20 requests every 5 seconds per IP** (help guide). It is "a current
  operational value, not a contractual commitment". Excess requests get `429`.
- No `X-RateLimit-*` or `Retry-After` headers on successful responses.
- About 30 API requests (plus the feed and the docs pages) over roughly 15 minutes did not hit a `429`. We did not try to trigger it, out of
  respect for clause (g).
- Capturing the fixtures took 16 sandbox requests (a few of them to find jobs that cover the edge
  cases), one at a time, about a second apart.
- Latency: 0.6 to 0.9 s per request, 1.3 s for a 66-job page (about 300 KB). An expanded job is
  about 9 KB.
- Responses are behind Cloudflare with `cache-control: max-age=0, private, must-revalidate` and a
  weak `ETag`, but `If-None-Match` still returned `200` (no `304`), so conditional requests do not
  save anything.
- No uptime commitment: GetOnBrd may change, limit or turn off the public API at any time.

## Limitations and gotchas

- **No public single-job endpoint.** `GET /jobs/{id}` is private (`401`).
- **Search needs a filter.** No "list all" via `/search/jobs` without `query` or another filter
  (`422`). Use categories or the feed for that.
- **`remote=true` excludes `remote_local`.** Remote jobs restricted to some countries only show up
  without that filter.
- **Search is literal.** Hyphenation changes results and there is no stemming; accents are ignored.
- **ID types change with expansion.** Collapsed relationships give numeric IDs
  (`company: { id: 646281259 }` in the sandbox fixtures); expanded ones give slugs or strings
  (`"techcom"`, `"agile"`, `"758591768"`). Location relationships also change `type`
  (`location_city` → `tenant_city`, `location_region` → `region`, `location_tenant` → `country`).
  Always expand and map on slugs or `locale_key`.
- **Two URL forms.** The API returns `/jobs/<slug>`, the feed `/jobs/<category>/<slug>`. Both point
  to the same job; dedup on `id`, not on URL.
- **Reposts.** The same position can appear several times with a different slug suffix
  (`desarrollador-a-full-stack-semi-senior-impetuous-frog-sandbox-santiago-dbdc` and `…-396d` in the
  fixtures). Cross-posting dedup has to catch these.
- **Mostly Spanish content.** `lang=en` does not translate jobs, and some reference names stay in
  Spanish.
- **Hidden salaries.** `min_salary` and `max_salary` are `null` when the company hides them (about
  60% of jobs in the feed).
- **HTML everywhere.** Descriptions need sanitizing before display and stripping for keyword
  matching.

## Open questions

1. **Slug stability:** does a job's `id` change if the company edits the title? If it does, an
   edited job looks like a new one plus a removed one. Worth watching across scrape runs.
2. **`published_at` on republish:** does it move when a job is republished? It affects "new since
   last run" logic.
3. **Salary currency, period and gross/net:** the JSON has amounts only. The feed prints
   `USD/month`, but is it always USD per month, even for jobs paid in local currency? And is it gross
   or net? Until this is confirmed (for example with GetOnBrd), the mapping keeps the raw amounts and
   leaves `currency`, `period` and `gross` as `null`.
4. **Applications kept after unpublishing:** ToS 7.1(d) asks to remove jobs within 24 hours of
   unpublishing. Can the Application Tracker keep the user's own record (title, company, URL) of a
   job they applied to? Our reading is that a personal record of an application is not "showing
   Public Data", but this is a product decision to confirm.
5. **AI CV tailoring:** clause (c) allows AI-generated analysis if labelled, and (f) only bans
   training. Sending a job description to the user's chosen AI agent through MCP looks allowed, but
   the user's AI provider might train on it. Should YaJob warn about this?
6. **Feed vs search:** should the provider use the feed as the main source (one request) instead of
   N search calls? Search gives better structure; the feed gives currency and expiry.
7. **Attribution in exports:** CSV/JSON exports should probably keep the source and URL columns to
   satisfy 7.1(a) if they are shared. Decide when the export feature is designed.
