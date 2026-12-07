# GetOnBrd fixtures

Responses from the GetOnBrd **sandbox**, `https://sandbox.getonbrd.dev`, **captured on
2026-12-07** for [`../../getonbrd.md`](../../getonbrd.md). The sandbox serves fake companies and
fake jobs on the same paths as the production API. Future provider tests can parse these files
without network access.

**No real job data is committed here.** Every file comes from the sandbox. We do not commit
production responses, because GetOnBrd's Terms (Section 7.1(d) and (e),
<https://www.getonbrd.com/about/tos#public-api-use>) forbid handing the data to third parties as a
dataset and require removing jobs once they are unpublished. A committed snapshot of production
data would break both rules.

The JSON files are pretty-printed with Prettier so `pnpm format:check` passes. Only whitespace
changed: each file parses to the same value as the raw response. Nothing else was trimmed or edited.
`feed.xml` is an excerpt of the sandbox feed (the first two jobs out of 96), closed with `</source>`
to keep it valid XML. Prettier does not format XML.

There are no API keys and no personal data.

| File                                  | Request (`https://sandbox.getonbrd.dev/api/v0` unless absolute)                                                                                                                                 | Status |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| `search-jobs.json`                    | `/search/jobs?query=react&per_page=5&lang=en`                                                                                                                                                   | 200    |
| `search-jobs-expanded.json`           | `/search/jobs?query=react&per_page=15&lang=en&expand[]=company&expand[]=tags&expand[]=seniority&expand[]=modality&expand[]=location_cities&expand[]=location_regions&expand[]=location_tenants` | 200    |
| `search-jobs-page-out-of-range.json`  | `/search/jobs?query=react&per_page=5&page=999&lang=en`                                                                                                                                          | 200    |
| `search-jobs-missing-filter.422.json` | `/search/jobs?per_page=1&lang=en`                                                                                                                                                               | 422    |
| `jobs-unauthorized.401.json`          | `/jobs/react-front-end-developer-parrotbot-remote` (private endpoint, no key)                                                                                                                   | 401    |
| `company.json`                        | `/companies/parrotbot?lang=en`                                                                                                                                                                  | 200    |
| `categories.json`                     | `/categories?lang=en`                                                                                                                                                                           | 200    |
| `tags.json`                           | `/tags?per_page=5&lang=en`                                                                                                                                                                      | 200    |
| `seniorities.json`                    | `/seniorities?lang=en`                                                                                                                                                                          | 200    |
| `modalities.json`                     | `/modalities?lang=en`                                                                                                                                                                           | 200    |
| `feed.xml`                            | `https://sandbox.getonbrd.dev/jobs/feed.xml` (excerpt)                                                                                                                                          | 200    |

The expanded search returns all 13 sandbox jobs that match `react`. Together they cover the cases
a provider has to handle:

- `fully_remote` jobs (`react-front-end-developer-parrotbot-remote`, …).
- A `remote_local` job open to a region, with `location_regions` set to `south_america`
  (`react-js-engineer-techcom-remote`).
- `hybrid` and `no_remote` jobs with one or several `location_cities`.
- Hidden salaries (`min_salary` and `max_salary` both `null`).
- Reposts of the same position with different slug suffixes (`…-santiago-dbdc`, `…-396d`, `…-d5fd`).

## Differences from production

The sandbox has the same response shapes as production, but some of its data differs. Tests should
not hard-code these values:

- URLs point to `sandbox.getonbrd.dev` and logos to the `getonbrd-staging` S3 bucket.
- Seniority and modality IDs are large numbers (for example `754705284`). Production uses `1`–`5`
  and `1`–`4` (see [`../../getonbrd.md`](../../getonbrd.md#reference-data)). Map on `locale_key`
  either way.
- `categories.json` has 17 entries, and 5 of them have `id: null` and `name: null`. Production
  returned 18 categories, all with a slug and a name. A parser should tolerate the nulls.
- Tag `keywords` are `null`. Production tags have comma-separated aliases.
- The sandbox has far fewer jobs than production (96 in the feed), so its counts and page totals
  say nothing about production.
