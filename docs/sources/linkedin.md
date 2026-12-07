# Source: LinkedIn Jobs (guest endpoints)

> Research for YAJ-19. It feeds YAJ-12 (the `JobProvider` contract and `NormalizedJob`) and the
> future LinkedIn provider.
>
> **Captured on 2026-12-03**, from one residential IP in Chile, without a login and without
> cookies. We made about 20 requests over roughly 8 minutes. LinkedIn changes this markup
> without notice, so treat every selector below as a snapshot and keep the fixtures up to date.

## TL;DR

- Both guest endpoints work without a login: they return **server-rendered HTML fragments**, not
  JSON.
- Each listing response has **10 job cards**. `start` is a plain result offset.
- Only some filters work: **`keywords`, `location`, `geoId` and `f_TPR`**. **`f_WT` (remote),
  `f_E` (experience) and `sortBy` are ignored** by the guest listing endpoint: they returned exactly
  the same job IDs, in the same order, as the unfiltered query.
- Rate limiting is aggressive and unpredictable. We got a `429` on the **4th request in ~40 s**
  and again with **15 s spacing**. We got no `429` across 12 requests spaced **≥ 20 s** apart. A
  `429` returns an obfuscated JavaScript challenge page and **no `Retry-After` header**. The next
  request ~75 s later succeeded.
- We saw no authwall redirect on these endpoints or on the public `/jobs/view/{id}` page.
- The **detail page has no workplace type (remote/hybrid/on-site) and no absolute posting date**.
  The external apply URL is not shown to guests either. The listing card has a day-precision date.
- **Legal:** `robots.txt` disallows `/` for all user agents and lists `/jobs-guest/` explicitly.
  LinkedIn's User Agreement forbids scraping. **Decision:** LinkedIn ships as an **opt-in
  restricted source** under the rules in
  [CONTRIBUTING.md](../../CONTRIBUTING.md#opt-in-restricted-sources): disabled by default, with an
  explicit warning before it runs. See [Legal / ToS caveats](#legal--tos-caveats).

## Endpoints

| Purpose         | Method + URL                                                                   | Response                                                                                             |
| --------------- | ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| Search listing  | `GET https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search?…` | `200 text/html`: a list of `<li>` job cards, no `<html>`/`<body>`                                    |
| Job detail      | `GET https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/{jobId}`          | `200 text/html`: detail fragment (top card, salary, description, criteria)                           |
| Public job page | `GET https://www.linkedin.com/jobs/view/{jobId}`                               | `200 text/html`: full page (~300 KB) that embeds the same detail markup. Not needed by the provider. |

Notes:

- Every response sets cookies (`JSESSIONID`, `bcookie`, `bscookie`, `lidc`, `lang`, `__cf_bm`). We
  never sent any cookies back. The provider should be **stateless and must not persist cookies**.
- The site is fronted by Cloudflare (`server: cloudflare`, `cf-ray`). Responses came from several
  LinkedIn fabrics (`x-li-fabric: prod-lva1 | prod-lor1 | prod-ltx1`), and `429`s came from more
  than one of them.
- Status codes we observed:

  | Case                                                     | Status | Body                           |
  | -------------------------------------------------------- | ------ | ------------------------------ |
  | Normal listing / detail                                  | `200`  | HTML fragment (28–32 KB)       |
  | Rate limited                                             | `429`  | ~24 KB obfuscated JS challenge |
  | Unknown job ID (`/jobPosting/1`)                         | `404`  | empty                          |
  | Offset past the end (`start=1000` on a small result set) | `400`  | empty                          |

## Listing parameters

"Tested" means we sent the parameter during this research and compared the results.

| Param                                | Example                        | Status     | Notes                                                                                                                                                                            |
| ------------------------------------ | ------------------------------ | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `keywords`                           | `Frontend%20Developer`         | ✅ works   | Free text, URL-encoded.                                                                                                                                                          |
| `location`                           | `Chile`, `Germany`             | ✅ works   | Free text. `Germany` returned only German locations.                                                                                                                             |
| `geoId`                              | `104621616` (Chile)            | ✅ works   | Without `location`, it returned the same Chile results. More stable than free text; we found no public lookup endpoint for IDs (open question).                                  |
| `start`                              | `0`, `10`, `25`                | ✅ works   | Result offset. Each response has 10 cards, so step by **10**. Arbitrary offsets also work (`25` returned results 25–34). Pages `0` and `10` did not overlap.                     |
| `f_TPR`                              | `r86400`                       | ✅ works   | Posted within N seconds. `r86400` (24 h) returned only dates from 2026-12-02 and 2026-12-03. `r604800` (week) and `r2592000` (month) are the usual values; we did not test them. |
| `f_WT`                               | `2` (remote)                   | ❌ ignored | `1` on-site, `2` remote, `3` hybrid on the logged-in site. For Chile and Germany, the IDs and order matched the unfiltered query exactly.                                        |
| `f_E`                                | `1` (intern), `4` (mid-senior) | ❌ ignored | `1` internship … `6` executive on the logged-in site. Results matched the unfiltered query exactly.                                                                              |
| `sortBy`                             | `DD` (date desc)               | ❌ ignored | The results were not sorted by date.                                                                                                                                             |
| `f_JT`, `f_C`, `distance`, `pageNum` | –                              | not tested | Job type, company and radius filters exist on the logged-in site.                                                                                                                |

Since `f_WT` and `f_E` do nothing, **remote and seniority filtering has to happen in YaJob**. We
can match on the title, location and description, and use the detail page's _Seniority level_
criterion.

## HTML structure and selectors

The fixtures are in [`fixtures/linkedin/`](fixtures/linkedin/):

| File                                                     | What                                                                                                                           |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `2026-12-03-search-frontend-developer-chile-start0.html` | Listing, `keywords=Frontend Developer&location=Chile&start=0` (10 cards)                                                       |
| `2026-12-03-job-posting-1000000011-with-salary.html`     | Detail with a salary range, offsite apply, "Over 200 applicants"                                                               |
| `2026-12-03-job-posting-1000000007-with-recruiter.html`  | Detail with on-site (Easy) apply and a "message the job poster" block. **The recruiter's name and profile slug are redacted.** |

The fixtures are raw HTML, ignored by Prettier (`.prettierignore`). They keep the markup LinkedIn
served on 2026-12-03, but **all job content is synthetic**: company names, slugs and IDs, job titles
and IDs, descriptions, salaries, applicant counts and logo URLs were replaced with fake values. The
examples in the tables below quote those synthetic values. The per-request identifiers (`refId`,
`trackingId`, `data-tracking-id`, `data-reference-id`, `referenceId`, `loginCsrfParam`) are
replaced with deterministic placeholders such as `fixtureTrkId0000000001==`. See
[`fixtures/linkedin/README.md`](fixtures/linkedin/README.md) for provenance and every edit.

Company and job links use **country subdomains** (`cl.`, `de.`, `ch.`, `es.linkedin.com`, …)
depending on the company or posting, not on the request. Normalize every LinkedIn URL to
`https://www.linkedin.com` and strip `trk` (and `refId`/`trackingId`/`position`/`pageNum`) before
storing it or using it for deduplication.

### Listing card (`seeMoreJobPostings/search`)

The response is a flat sequence of `<li>` elements. Each one wraps a
`div.base-card.job-search-card`.

| Field             | Selector                                                           | Example / notes                                                                                                                                                                                         |
| ----------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Card root         | `li > div.job-search-card` (also `.base-search-card`)              |                                                                                                                                                                                                         |
| Job ID            | `div.job-search-card[data-entity-urn]` → `urn:li:jobPosting:(\d+)` | `1000000001`. Fallback: the trailing `-(\d+)` in the link path.                                                                                                                                         |
| Job URL           | `a.base-card__full-link[href]`                                     | `https://cl.linkedin.com/jobs/view/<slug>-1000000001?position=1&pageNum=0&refId=…&trackingId=…`. Country subdomain plus tracking params: **canonicalize** to `https://www.linkedin.com/jobs/view/{id}`. |
| Title             | `h3.base-search-card__title`                                       | Trim the whitespace. The same text is also in `a.base-card__full-link > span.sr-only`.                                                                                                                  |
| Company name      | `h4.base-search-card__subtitle a.hidden-nested-link`               | `Acme Digital`. Fall back to the `h4` text (some companies may have no link; not observed).                                                                                                             |
| Company URL       | `h4.base-search-card__subtitle a[href]`                            | `https://www.linkedin.com/company/acme-digital?trk=…`: strip `trk` and normalize the host (`cl.`/`ch.`/`es.linkedin.com` also appear) to `www`.                                                         |
| Company logo      | `.search-entity-media img[data-delayed-url]`                       | Lazy-loaded, so read `data-delayed-url`, not `src`. A signed `media.licdn.com` URL (a `media.example.invalid` placeholder in the fixtures).                                                             |
| Location          | `span.job-search-card__location`                                   | `Santiago Metropolitan Region, Chile`, `Chile`, `Las Condes, Santiago Metropolitan Region, Chile`. Free text with variable granularity.                                                                 |
| Posted date       | `.base-search-card__metadata time[datetime]`                       | `datetime="2026-11-17"`: **date only**, no time or timezone. ⚠️ Recent posts use the class `job-search-card__listdate--new` _instead of_ `job-search-card__listdate`, so do not select by that class.   |
| Posted (relative) | same `time` element, text                                          | `2 weeks ago`. Depends on `Accept-Language`.                                                                                                                                                            |
| Benefits / badges | `.job-posting-benefits__text`                                      | `Be an early applicant`. Optional.                                                                                                                                                                      |
| Salary            | `.job-search-card__salary-info`                                    | **Not seen** in the Chile/Germany captures. Other markets (e.g. the US) reportedly show it on cards. Treat it as optional; the detail page is the reliable source.                                      |

### Detail fragment (`jobPosting/{jobId}`)

| Field              | Selector                                                                                                                                                                                                                          | Example / notes                                                                                                                                                                                   |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Job ID             | `code#decoratedJobPostingId` (value inside an HTML comment: `<!--"1000000011"-->`)                                                                                                                                                | Useful to check that the response matches the requested ID.                                                                                                                                       |
| Title              | `h2.top-card-layout__title` (also `.topcard__title`)                                                                                                                                                                              | `Staff Frontend Engineer`                                                                                                                                                                         |
| Canonical-ish URL  | `a.topcard__link[href]`                                                                                                                                                                                                           | `https://de.linkedin.com/jobs/view/staff-frontend-engineer-at-fixture-ai-1000000011?trk=…`                                                                                                        |
| Company name       | `a.topcard__org-name-link`                                                                                                                                                                                                        | `Fixture AI`                                                                                                                                                                                      |
| Company URL        | `a.topcard__org-name-link[href]`                                                                                                                                                                                                  | `https://de.linkedin.com/company/fixture-ai?trk=…`: strip `trk` and normalize the host to `www`.                                                                                                  |
| Location           | `.topcard__flavor-row:first-child .topcard__flavor--bullet`                                                                                                                                                                       | `Berlin, Berlin, Germany`                                                                                                                                                                         |
| Posted (relative)  | `span.posted-time-ago__text`                                                                                                                                                                                                      | `23 hours ago`, `1 week ago`. **No absolute date on the detail page**, so use the listing card's `datetime`. Gets the extra class `posted-time-ago__text--new` when recent.                       |
| Applicants         | `.num-applicants__caption`                                                                                                                                                                                                        | `42 applicants` (a `span`) or `Over 200 applicants` (a `figure > figcaption`). The selector matches both.                                                                                         |
| Apply type         | `button.apply-button[data-tracking-control-name="public_jobs_apply-link-onsite"]` → Easy Apply; `button[data-modal="job-details-topcard-apply-modal"]` / `[data-svg-class-name="apply-button__offsite-apply-icon-svg"]` → offsite | Guests **never see the external apply URL**: offsite apply opens a sign-in modal. The offsite button has no `apply-button` class. `/jobs/view/externalApply/` is also disallowed in `robots.txt`. |
| Salary heading     | `section.compensation h2.core-section-container__title`                                                                                                                                                                           | `Fixture AI provided pay range`. The section is absent when there is no salary.                                                                                                                   |
| Salary range       | `section.compensation .compensation__salary` (also `div.salary`)                                                                                                                                                                  | `€70,000.00/yr - €90,000.00/yr`. Parse it as `<currency symbol><amount>/<period> - …`. Base pay label: `.compensation__heading`.                                                                  |
| Description (HTML) | `.description__text .show-more-less-html__markup`                                                                                                                                                                                 | Full description HTML (`<strong>`, `<br>`, `<ul>`, …). The "clamp after 5 lines" is CSS only; the whole text is in the markup. **Sanitize before rendering.**                                     |
| Criteria list      | `ul.description__job-criteria-list > li.description__job-criteria-item`                                                                                                                                                           | Each item has `h3.description__job-criteria-subheader` (label) and `span.description__job-criteria-text` (value). Match on the label text: the set varies per posting.                            |
| ├ Seniority level  | label `Seniority level`                                                                                                                                                                                                           | `Associate`, `Not Applicable`. LinkedIn's values: Internship, Entry level, Associate, Mid-Senior level, Director, Executive, Not Applicable.                                                      |
| ├ Employment type  | label `Employment type`                                                                                                                                                                                                           | `Full-time` (also Part-time, Contract, Temporary, Internship, Volunteer, Other).                                                                                                                  |
| ├ Job function     | label `Job function`                                                                                                                                                                                                              | Not present in our two fixtures; it shows up on other postings.                                                                                                                                   |
| └ Industries       | label `Industries`                                                                                                                                                                                                                | `Software Development`                                                                                                                                                                            |
| Recruiter / poster | `.message-the-recruiter`                                                                                                                                                                                                          | Contains a **person's name and profile URL**. **Do not store it** (personal data, not needed).                                                                                                    |
| Workplace type     | –                                                                                                                                                                                                                                 | **Not present.** Guests see no remote/hybrid/on-site field. You can only infer it from the title ("Remote Work"), the location or the description.                                                |

The labels ("Seniority level", "2 weeks ago", etc.) are localized. Send `Accept-Language: en-US`
so the provider can match English labels. Our captures used `en-US,en;q=0.9`.

## Proposed `NormalizedJob` mapping

> [!NOTE]
> The contract has landed (YAJ-12): see [`../job-providers.md`](../job-providers.md) for the final
> `NormalizedJob` and how LinkedIn maps to it. The draft below is kept as research history.

The type did not exist yet when this was written (YAJ-12). We proposed these fields. ⚠️ marks gaps on the LinkedIn side.

| `NormalizedJob` field | Type (proposal)                                                                                              | LinkedIn source                                           | Notes                                                                                                                  |
| --------------------- | ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `source`              | `'linkedin'`                                                                                                 | constant                                                  |                                                                                                                        |
| `sourceId`            | `string`                                                                                                     | card `data-entity-urn` / detail `#decoratedJobPostingId`  | Numeric string; keep it as a string.                                                                                   |
| `url`                 | `string`                                                                                                     | `https://www.linkedin.com/jobs/view/{sourceId}`           | Built from the ID instead of the tracked, country-specific `href`.                                                     |
| `title`               | `string`                                                                                                     | card title / detail title                                 |                                                                                                                        |
| `company.name`        | `string`                                                                                                     | card subtitle / `topcard__org-name-link`                  |                                                                                                                        |
| `company.url`         | `string?`                                                                                                    | company link without `trk`                                |                                                                                                                        |
| `company.logoUrl`     | `string?`                                                                                                    | card `img[data-delayed-url]`                              | Signed CDN URL; it may expire. Optional.                                                                               |
| `location.raw`        | `string`                                                                                                     | card / detail location                                    | Free text. Parsing into city/region/country is best effort (country = last comma-separated segment).                   |
| `workplaceType`       | `'remote' \| 'hybrid' \| 'onsite' \| 'unknown'`                                                              | ⚠️ none                                                   | Heuristic only: title/description keywords. Default `unknown`. `f_WT` cannot help (ignored).                           |
| `seniority`           | `'intern' \| 'entry' \| 'associate' \| 'mid_senior' \| 'director' \| 'executive' \| null`                    | detail criterion _Seniority level_                        | `Not Applicable` → `null`. Needs a detail fetch. Keep `seniorityRaw` too.                                              |
| `employmentType`      | `'full_time' \| 'part_time' \| 'contract' \| 'temporary' \| 'internship' \| 'other' \| null`                 | detail criterion _Employment type_                        | Needs a detail fetch.                                                                                                  |
| `salary`              | `{ min?: number; max?: number; currency: string; period: 'hour' \| 'month' \| 'year'; raw: string } \| null` | `.compensation__salary`                                   | Optional; uncommon outside some markets. Map symbols (`€` → `EUR`, `$` is ambiguous: keep `raw`, guess from location). |
| `postedAt`            | `string` (ISO date, day precision)                                                                           | card `time[datetime]`                                     | ⚠️ Date only, no time; the detail page has only relative text. We may need a `postedAtPrecision: 'day'` flag.          |
| `description`         | `{ html: string; text: string }`                                                                             | `.show-more-less-html__markup`                            | Needs a detail fetch. Sanitize the HTML. Store the text for keyword scoring (title vs description).                    |
| `applyType`           | `'source' \| 'external' \| 'unknown'`                                                                        | apply button attributes                                   | ⚠️ The external apply URL is hidden from guests: `url` (the LinkedIn page) is the only link.                           |
| `extra`               | `Record<string, unknown>`                                                                                    | industries, job function, applicants text, benefit badges | Provider-specific values that do not deserve a first-class field.                                                      |
| `fetchedAt`           | `string` (ISO datetime)                                                                                      | provider clock                                            | For staleness and re-checks.                                                                                           |

Suggestions for the contract (YAJ-12):

- **Two-phase fetch:** `search()` returns partial jobs (listing card fields). `getDetails(sourceId)`
  enriches them. The core should fetch details only for **new** `sourceId`s, after deduplication.
  This saves most detail requests, and request count is the main constraint here.
- Mark fields that may be **absent per source** (`workplaceType`, `seniority`, `salary`,
  `description` before enrichment) as optional/nullable, instead of letting providers make values
  up.
- Keep the raw source strings next to normalized enums (`seniorityRaw`, `salary.raw`,
  `location.raw`), so normalization can improve without refetching.
- Let a provider declare which search filters it supports server-side. For LinkedIn that is
  `keywords`, `location`, `postedWithin`. The core then applies the remaining filters (remote,
  seniority) client-side.

## Rate limits and blocking

All requests are listed below. The first one used no extra headers (curl's default `User-Agent`).
The second used a Chrome desktop `User-Agent`, and the rest used the Chrome UA plus
`Accept-Language: en-US`. No cookies were sent. The browser UA was a research shortcut, not a
recommendation: the provider must identify itself honestly (see
[User-Agent policy](#user-agent-policy)).

| UTC time            | Request                                                         | Gap since previous | Result                      |
| ------------------- | --------------------------------------------------------------- | ------------------ | --------------------------- |
| 15:35:00            | listing start=0 (curl UA)                                       | –                  | 200                         |
| 15:35:06            | listing start=0 (browser UA)                                    | 6 s                | 200                         |
| 15:35:31            | listing start=10                                                | 25 s               | 200                         |
| 15:35:38            | listing start=25                                                | 7 s                | **429**                     |
| 15:36:54            | listing start=25 (retry)                                        | 76 s               | 200                         |
| 15:37:08            | listing `f_WT=2`                                                | 14 s               | 200                         |
| 15:37:23            | listing `f_TPR=r86400`                                          | 15 s               | **429**                     |
| 15:37:39            | listing `f_E=4`                                                 | 16 s               | 200                         |
| 15:37:55            | listing `geoId`+`sortBy=DD`                                     | 16 s               | 200                         |
| 15:38:33            | listing `f_TPR=r86400` (retry)                                  | 38 s               | 200                         |
| 15:38:54 → 15:42:29 | 4 listings, 2 details, 1 past-end, 1 unknown ID, 1 `/jobs/view` | ~20 s each         | 200 / 200 / 400 / 404 / 200 |

What we saw:

- **`429` arrives early and without warning.** There is no `Retry-After` and no `X-RateLimit-*`
  header. The body is an obfuscated JavaScript page that computes an HMAC and sets a cookie, i.e. a
  bot challenge. **The provider must not try to solve or bypass it.** Treat it as "stop for now".
- A `429` does not last long at this volume. The next request 38–76 s later succeeded. We don't
  know how it escalates under sustained load (longer bans, captchas, or IP-level blocks are
  plausible).
- **No authwall redirects** (no `3xx` to `/authwall` or `/login`) on the guest endpoints or on
  `/jobs/view/{id}`. Other people report that authwalls appear on `/jobs/view` after heavier use.
  We did not reproduce that and did not try to.
- Neither `User-Agent` was rejected (curl's default UA got a `200` once), but one request proves
  little. The `429`s came with the browser UA, so a browser UA does not prevent rate limiting. We
  did **not** test a `YaJob/…` UA.
- The sample is small (≈20 requests, one IP, one time window). Treat these numbers as a lower
  bound on caution, not a measured quota.

### Recommended request pacing for the provider

- **Sequential requests only**, no concurrency.
- **≥ 30 s between requests, plus random jitter (0–10 s).** We saw `429`s at 7 s and 15 s, and none
  across 12 requests at ≥ 20 s; 30 s leaves a margin.
- **On `429`: stop the run for this source**, record it, and back off for at least **5 minutes**,
  doubling on each consecutive `429` (cap at a few hours). Do not retry the same request
  immediately. Surface the state in the UI ("LinkedIn is rate limiting; next attempt at …").
- **Per-run budget**, for example ≤ 10 listing pages (100 cards) per search profile and ≤ 50 detail
  requests per run, both configurable. Always use `f_TPR` (e.g. `r86400` for daily runs) to keep
  result sets small instead of paging deep.
- **Fetch details only for new job IDs** (dedup first). Re-fetch details rarely, if ever.
- **Stop paging** when a page has fewer than 10 cards, when it returns `400`, or when the per-run
  budget is spent. Do not stop based on card dates: results are **not sorted by date** (the
  `start=0` fixture goes 2026-11-17, 12-01, 11-18, 11-11, 11-27, …), so an old card does not mean
  the rest of the pages are old too. `f_TPR` is what keeps old results out.
- Treat `404` on detail as "posting removed".
- Send the honest `User-Agent` described below and `Accept-Language: en-US`. Do not rotate UAs, IPs
  or proxies, and do not persist or replay cookies. That would be evasion and is out of scope for
  the project.
- Default schedule: **at most a few runs per day**, and only after the user has enabled the source
  (see [Legal / ToS caveats](#legal--tos-caveats)).

### User-Agent policy

- The provider sends a stable, honest UA: `YaJob/<version> (+https://github.com/KJulo/yajob)`. It
  never sends a browser UA and never rotates UAs. This follows the provider rules in
  [CONTRIBUTING.md](../../CONTRIBUTING.md#adding-a-new-job-source).
- Evidence so far: curl's default UA got a `200` on its only request, and the `429`s happened with
  a Chrome UA. A `YaJob/…` UA was not tested, so we don't know yet whether LinkedIn treats it
  differently.
- If LinkedIn blocks the honest UA when the provider is implemented, record it as evidence here and
  let the maintainer decide (open question #2). Do not switch to a browser UA silently.

## Legal / ToS caveats

- **`robots.txt`** (fetched 2026-12-03) starts with: _"The use of robots or other automated means to
  access LinkedIn without the express permission of LinkedIn is strictly prohibited."_ It ends with
  `User-agent: *` / `Disallow: /`, and even the whitelisted search engine bots get
  `Disallow: /jobs-guest/` and `Disallow: /jobs/view/externalApply/`.
- The [**LinkedIn User Agreement**](https://www.linkedin.com/legal/user-agreement) (section 8.2,
  "Don'ts") forbids using software, scripts, robots or crawlers to scrape the Services or copy data
  from them. Using these endpoints from YaJob breaches those terms, logged in or not.
- **Case law** (context only, not legal advice, and YaJob draws no conclusion from it):
  - [_hiQ Labs v. LinkedIn_, 9th Cir. 2022](https://cdn.ca9.uscourts.gov/datastore/opinions/2022/04/18/17-16783.pdf)
    reviewed a **preliminary injunction**. The court found that hiQ had raised serious questions
    about whether the US CFAA's "without authorization" covers publicly accessible pages. It was
    not a final ruling on the merits, it did not decide contract claims, and it says nothing about
    other laws or jurisdictions. The 2022 opinion came on remand after the US Supreme Court's
    [_Van Buren v. United States_ (2021)](https://www.supremecourt.gov/opinions/20pdf/19-783_k53l.pdf),
    a CFAA case that did not involve scraping public websites.
  - Back in the district court, hiQ was later found to have breached the User Agreement, and the
    case ended in late 2022 with a settlement and a permanent injunction against hiQ
    ([summary](https://en.wikipedia.org/wiki/HiQ_Labs_v._LinkedIn)).
  - What is clear from the terms alone: using these endpoints breaches LinkedIn's contract, and
    LinkedIn can block IPs and ban accounts. That is one reason YaJob never uses a session.
- Other jurisdictions (EU/GDPR, Chile, …) add data protection rules for **personal data**. Job
  postings mostly aren't personal data, but recruiter names and "people you know" blocks are. The
  provider must **drop the `.message-the-recruiter` block and similar sections**.

### Decision: opt-in restricted source

The maintainer decided to keep LinkedIn as an **opt-in restricted source**, a category defined in
[CONTRIBUTING.md](../../CONTRIBUTING.md#opt-in-restricted-sources) for sites whose terms or
`robots.txt` restrict automated access. Opt-in alone is not enough. The LinkedIn provider must
meet every rule of that category:

- **Disabled by default.** The user has to enable it explicitly.
- **Warning before it runs.** It names the restriction (LinkedIn's User Agreement and `robots.txt`
  forbid automated access) and the risks: IP or account blocking, and a breach of LinkedIn's
  terms. The user is responsible for enabling it.
- **No credentials, logged-in sessions or cookies.** It never stores or replays the cookies that
  LinkedIn sets.
- **No evasion:** no UA or IP rotation, no proxies, no solving of the `429` JavaScript challenge or
  CAPTCHAs, no fingerprint spoofing. It uses the honest UA from the
  [User-Agent policy](#user-agent-policy).
- **Conservative rate limits** with backoff on `429` ([pacing above](#recommended-request-pacing-for-the-provider)).

It also stores only what's needed to show and track the job, plus a link back to LinkedIn. This
is consistent with the [VISION](../VISION.md) principle _"Respectful scraping … Users are
responsible for complying with each site's terms."_

## Open questions

1. **Resolved: how to ship it.** LinkedIn ships as an opt-in restricted source under the amended
   [CONTRIBUTING.md](../../CONTRIBUTING.md#opt-in-restricted-sources) rules (see
   [Decision](#decision-opt-in-restricted-source)). Still open for the implementation: the exact
   warning text and where the UI shows it (YAJ-12 and the provider ticket).
2. **User-Agent:** the policy is an honest `YaJob/<version> (+repo URL)` UA.
   - **Live check (2026-12-07, YAJ-20):** tested 2 real requests from this machine using the shared
     `HttpClient` (`User-Agent: YaJob/0.0.0 (+https://github.com/KJulo/yajob)`,
     `Accept-Language: en-US,en;q=0.9`, no cookies, `LINKEDIN_SOURCE_POLICY` 30 s + 0–10 s jitter,
     `stopOn429: true`):
     1. Listing (`seeMoreJobPostings/search?keywords=Frontend+Developer&location=Chile&f_TPR=r604800&start=0`):
        **HTTP `200`** (739 ms). Parsed **10/10** job cards, all 10 passed `NormalizedJobSchema`
        (10/10 with date, location and company URL). No authwall or `999`.
     2. Detail (`jobPosting/{id}`, ~33 s later): **HTTP `429`** (283 ms). Stopped immediately with
        no retry, producing `JobProviderError` (`kind: 'rate_limited'`, 5 min cooldown).
   - **Takeaway (needs maintainer decision):** LinkedIn did not outright block the honest UA on the
     first listing request, but rate-limited the second request (`jobPosting/{id}`) with `429` even
     after ~33 s spacing (whereas the 2026-12-03 Chrome-UA capture saw no `429` at ≥ 20 s). It is
     not yet clear whether that `429` was UA-dependent, detail-endpoint-specific, or transient
     burst/IP throttling. The provider ships with `LINKEDIN_FETCH_DETAIL=false` by default and fails
     visibly on `429` without retrying or switching UAs.
3. **Remote filtering:** `f_WT` is ignored, so do we accept heuristics (title/location/description
   keywords, ES/EN) for `workplaceType`? Should the contract allow `unknown`?
4. **`geoId` lookup:** no public guest endpoint for location → `geoId` was found. Should search
   profiles use the free-text `location` (works, but may be ambiguous), or should we ship a small
   curated `geoId` table (e.g. Chile `104621616`)?
5. **Paging limits:** past-the-end returned `400` at `start=1000` on a small result set. Is there a
   hard cap on `start` for big result sets (people commonly report ~1000)? Does an empty page in
   range return `200` with no cards or `400`? We did not test this, to save requests.
6. **Card salary:** do `.job-search-card__salary-info` values show up for some locations (US)?
   This needs a capture from such a market.
7. **`postedAt` precision:** is a day-precision date enough for "new since last run"? Should we
   combine it with first-seen time (`firstSeenAt`) in the core?
8. **Sustained limits:** how does blocking escalate after repeated `429`s (longer bans, authwall,
   captcha)? We won't probe this on purpose. The provider should log `429`/`3xx` events so real use
   can tell us.
9. **Localization:** do non-English `Accept-Language` values or country subdomains change the
   markup or class names, beyond the label text?
