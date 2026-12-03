# Source: LinkedIn Jobs (guest endpoints)

> Research for [YAJ-19](https://linear.app/ignacioproyect/issue/YAJ-19). It feeds YAJ-12 (the
> `JobProvider` contract and `NormalizedJob`) and the future LinkedIn provider.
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
  LinkedIn's User Agreement forbids scraping. See [Legal / ToS caveats](#legal--tos-caveats); the
  project needs to decide on this before shipping the provider.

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
| `2026-12-03-job-posting-4492735110-with-salary.html`     | Detail with a salary range, offsite apply, "Over 200 applicants"                                                               |
| `2026-12-03-job-posting-4496942008-with-recruiter.html`  | Detail with on-site (Easy) apply and a "message the job poster" block. **The recruiter's name and profile slug are redacted.** |

The fixtures are raw HTML, ignored by Prettier (`.prettierignore`). The `data-tracking-id` and
`refId` values are random per-request identifiers. They are not tied to any account, because we
sent no cookies.

### Listing card (`seeMoreJobPostings/search`)

The response is a flat sequence of `<li>` elements. Each one wraps a
`div.base-card.job-search-card`.

| Field             | Selector                                                           | Example / notes                                                                                                                                                                                         |
| ----------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Card root         | `li > div.job-search-card` (also `.base-search-card`)              |                                                                                                                                                                                                         |
| Job ID            | `div.job-search-card[data-entity-urn]` → `urn:li:jobPosting:(\d+)` | `4491708525`. Fallback: the trailing `-(\d+)` in the link path.                                                                                                                                         |
| Job URL           | `a.base-card__full-link[href]`                                     | `https://cl.linkedin.com/jobs/view/<slug>-4491708525?position=1&pageNum=0&refId=…&trackingId=…`. Country subdomain plus tracking params: **canonicalize** to `https://www.linkedin.com/jobs/view/{id}`. |
| Title             | `h3.base-search-card__title`                                       | Trim the whitespace. The same text is also in `a.base-card__full-link > span.sr-only`.                                                                                                                  |
| Company name      | `h4.base-search-card__subtitle a.hidden-nested-link`               | `BairesDev`. Fall back to the `h4` text (some companies may have no link; not observed).                                                                                                                |
| Company URL       | `h4.base-search-card__subtitle a[href]`                            | `https://www.linkedin.com/company/bairesdev?trk=…`: strip the `trk` param.                                                                                                                              |
| Company logo      | `.search-entity-media img[data-delayed-url]`                       | Lazy-loaded, so read `data-delayed-url`, not `src`. A signed `media.licdn.com` URL.                                                                                                                     |
| Location          | `span.job-search-card__location`                                   | `Santiago Metropolitan Region, Chile`, `Chile`, `Las Condes, Santiago Metropolitan Region, Chile`. Free text with variable granularity.                                                                 |
| Posted date       | `.base-search-card__metadata time[datetime]`                       | `datetime="2026-11-17"`: **date only**, no time or timezone. ⚠️ Recent posts use the class `job-search-card__listdate--new` _instead of_ `job-search-card__listdate`, so do not select by that class.   |
| Posted (relative) | same `time` element, text                                          | `2 weeks ago`. Depends on `Accept-Language`.                                                                                                                                                            |
| Benefits / badges | `.job-posting-benefits__text`                                      | `Be an early applicant`. Optional.                                                                                                                                                                      |
| Salary            | `.job-search-card__salary-info`                                    | **Not seen** in the Chile/Germany captures. Other markets (e.g. the US) reportedly show it on cards. Treat it as optional; the detail page is the reliable source.                                      |

### Detail fragment (`jobPosting/{jobId}`)

| Field              | Selector                                                                                                                                                                                             | Example / notes                                                                                                                                                                        |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Job ID             | `code#decoratedJobPostingId` (value inside an HTML comment: `<!--"4492735110"-->`)                                                                                                                   | Useful to check that the response matches the requested ID.                                                                                                                            |
| Title              | `h2.top-card-layout__title` (also `.topcard__title`)                                                                                                                                                 | `Senior Frontend Engineer`                                                                                                                                                             |
| Canonical-ish URL  | `a.topcard__link[href]`                                                                                                                                                                              | `https://de.linkedin.com/jobs/view/senior-frontend-engineer-at-peec-ai-4492735110?trk=…`                                                                                               |
| Company name       | `a.topcard__org-name-link`                                                                                                                                                                           | `Peec AI`                                                                                                                                                                              |
| Company URL        | `a.topcard__org-name-link[href]`                                                                                                                                                                     | Strip `trk`.                                                                                                                                                                           |
| Location           | `.topcard__flavor-row:first-child .topcard__flavor--bullet`                                                                                                                                          | `Berlin, Berlin, Germany`                                                                                                                                                              |
| Posted (relative)  | `span.posted-time-ago__text`                                                                                                                                                                         | `23 hours ago`, `1 week ago`. **No absolute date on the detail page**, so use the listing card's `datetime`. Gets the extra class `posted-time-ago__text--new` when recent.            |
| Applicants         | `.num-applicants__caption`                                                                                                                                                                           | `60 applicants` (a `span`) or `Over 200 applicants` (a `figure > figcaption`). The selector matches both.                                                                              |
| Apply type         | `button.apply-button[data-tracking-control-name="public_jobs_apply-link-onsite"]` → Easy Apply; `[data-modal="job-details-topcard-apply-modal"]` / `.apply-button__offsite-apply-icon-svg` → offsite | Guests **never see the external apply URL**: offsite apply opens a sign-in modal. `/jobs/view/externalApply/` is also disallowed in `robots.txt`.                                      |
| Salary heading     | `section.compensation h2.core-section-container__title`                                                                                                                                              | `Peec AI provided pay range`. The section is absent when there is no salary.                                                                                                           |
| Salary range       | `section.compensation .compensation__salary` (also `div.salary`)                                                                                                                                     | `€100,000.00/yr - €150,000.00/yr`. Parse it as `<currency symbol><amount>/<period> - …`. Base pay label: `.compensation__heading`.                                                     |
| Description (HTML) | `.description__text .show-more-less-html__markup`                                                                                                                                                    | Full description HTML (`<strong>`, `<br>`, `<ul>`, …). The "clamp after 5 lines" is CSS only; the whole text is in the markup (~3.3 KB in the fixture). **Sanitize before rendering.** |
| Criteria list      | `ul.description__job-criteria-list > li.description__job-criteria-item`                                                                                                                              | Each item has `h3.description__job-criteria-subheader` (label) and `span.description__job-criteria-text` (value). Match on the label text: the set varies per posting.                 |
| ├ Seniority level  | label `Seniority level`                                                                                                                                                                              | `Associate`, `Not Applicable`. LinkedIn's values: Internship, Entry level, Associate, Mid-Senior level, Director, Executive, Not Applicable.                                           |
| ├ Employment type  | label `Employment type`                                                                                                                                                                              | `Full-time` (also Part-time, Contract, Temporary, Internship, Volunteer, Other).                                                                                                       |
| ├ Job function     | label `Job function`                                                                                                                                                                                 | Not present in our two fixtures; it shows up on other postings.                                                                                                                        |
| └ Industries       | label `Industries`                                                                                                                                                                                   | `Software Development`                                                                                                                                                                 |
| Recruiter / poster | `.message-the-recruiter`                                                                                                                                                                             | Contains a **person's name and profile URL**. **Do not store it** (personal data, not needed).                                                                                         |
| Workplace type     | –                                                                                                                                                                                                    | **Not present.** Guests see no remote/hybrid/on-site field. You can only infer it from the title ("Remote Work"), the location or the description.                                     |

The labels ("Seniority level", "2 weeks ago", etc.) are localized. Send `Accept-Language: en-US`
so the provider can match English labels. Our captures used `en-US,en;q=0.9`.

## Proposed `NormalizedJob` mapping

The type does not exist yet (YAJ-12). We propose these fields. ⚠️ marks gaps on the LinkedIn side.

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

All requests are listed below. The first two used no extra headers (curl's default `User-Agent`)
and a Chrome desktop `User-Agent`; the rest used the Chrome UA plus `Accept-Language: en-US`. No
cookies were sent.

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
  little. The `429`s came with the browser UA, so the UA does not prevent rate limiting.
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
- **Stop paging** when a page has fewer than 10 cards, or returns `400`, or when every card is
  older than the last run.
- Treat `404` on detail as "posting removed".
- Send a stable `User-Agent` and `Accept-Language: en-US`. Do not rotate UAs, IPs or proxies, and
  do not persist or replay cookies. That would be evasion and is out of scope for the project.
- Default schedule: **at most a few runs per day**. The provider should be **opt-in** (see below).

## Legal / ToS caveats

- **`robots.txt`** (fetched 2026-12-03) starts with: _"The use of robots or other automated means to
  access LinkedIn without the express permission of LinkedIn is strictly prohibited."_ It ends with
  `User-agent: *` / `Disallow: /`, and even the whitelisted search engine bots get
  `Disallow: /jobs-guest/` and `Disallow: /jobs/view/externalApply/`.
- The **LinkedIn User Agreement** (section 8.2, "Don'ts") forbids using software, scripts, robots
  or crawlers to scrape the Services or copy data from them. Using these endpoints from YaJob
  breaches those terms, logged in or not.
- **Case law** (not legal advice): in _hiQ Labs v. LinkedIn_, the 9th Circuit (2022) held that
  scraping publicly accessible data is likely not "without authorization" under the US CFAA. hiQ
  was later found to have breached the User Agreement, and the case ended in a settlement with a
  permanent injunction against hiQ (late 2022). Bottom line: low criminal risk in the US for public
  pages, but **real contractual/civil risk**, and account bans for anyone logged in. That is why
  YaJob never uses a session.
- Other jurisdictions (EU/GDPR, Chile, …) add data protection rules for **personal data**. Job
  postings mostly aren't personal data, but recruiter names and "people you know" blocks are. The
  provider must **drop the `.message-the-recruiter` block and similar sections**.
- How this fits the project principles ([VISION](../VISION.md): _"Respectful scraping …
  Users are responsible for complying with each site's terms."_):
  - Ship the LinkedIn provider **disabled by default**. Enabling it should show a clear notice that
    it violates LinkedIn's terms and that the user is responsible.
  - Keep volume minimal (pacing above), make no attempt to evade blocking, and never log in.
  - Store only what's needed to show and track the job, plus a link back to LinkedIn.

## Open questions

1. **Ship it at all, or how?** Given the explicit `robots.txt` disallow and the ToS, should the
   LinkedIn provider be opt-in with a warning (our recommendation), live in a separate plugin
   package, or be dropped in favor of sources with an API? A maintainer has to decide.
2. **Remote filtering:** `f_WT` is ignored, so do we accept heuristics (title/location/description
   keywords, ES/EN) for `workplaceType`? Should the contract allow `unknown`?
3. **`geoId` lookup:** no public guest endpoint for location → `geoId` was found. Should search
   profiles use the free-text `location` (works, but may be ambiguous), or should we ship a small
   curated `geoId` table (e.g. Chile `104621616`)?
4. **Paging limits:** past-the-end returned `400` at `start=1000` on a small result set. Is there a
   hard cap on `start` for big result sets (people commonly report ~1000)? Does an empty page in
   range return `200` with no cards or `400`? We did not test this, to save requests.
5. **Card salary:** do `.job-search-card__salary-info` values show up for some locations (US)?
   This needs a capture from such a market.
6. **`postedAt` precision:** is a day-precision date enough for "new since last run"? Should we
   combine it with first-seen time (`firstSeenAt`) in the core?
7. **Sustained limits:** how does blocking escalate after repeated `429`s (longer bans, authwall,
   captcha)? We won't probe this on purpose. The provider should log `429`/`3xx` events so real use
   can tell us.
8. **Localization:** do non-English `Accept-Language` values or country subdomains change the
   markup or class names, beyond the label text?
