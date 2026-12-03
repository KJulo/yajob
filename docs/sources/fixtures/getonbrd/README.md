# GetOnBrd fixtures

Real responses from the GetOnBrd public API, **captured on 2026-12-03** for
[`../../getonbrd.md`](../../getonbrd.md). Future provider tests can parse them without network
access.

The JSON files are pretty-printed with Prettier so `pnpm format:check` passes. Only whitespace
changed: each file parses to the same value as the raw response. Nothing else was trimmed or edited.
`feed.xml` is an excerpt of the full feed (the first two jobs out of 979), closed with `</source>` to
keep it valid XML. Prettier does not format XML.

All data is public job and company data. There are no API keys and no personal data.

| File                                  | Request (`https://www.getonbrd.com/api/v0` unless absolute)                                                                                                                                       | Status |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| `search-jobs.json`                    | `/search/jobs?query=frontend&per_page=5&lang=en`                                                                                                                                                  | 200    |
| `search-jobs-expanded.json`           | `/search/jobs?query=frontend&per_page=5&lang=en&expand[]=company&expand[]=tags&expand[]=seniority&expand[]=modality&expand[]=location_cities&expand[]=location_regions&expand[]=location_tenants` | 200    |
| `search-jobs-page-out-of-range.json`  | `/search/jobs?query=frontend&per_page=5&page=999&lang=en`                                                                                                                                         | 200    |
| `search-jobs-missing-filter.422.json` | `/search/jobs?per_page=1&lang=en`                                                                                                                                                                 | 422    |
| `jobs-unauthorized.401.json`          | `/jobs/software-engineer-full-stack-xintec-santiago` (private endpoint, no key)                                                                                                                   | 401    |
| `company.json`                        | `/companies/xintec?lang=en`                                                                                                                                                                       | 200    |
| `categories.json`                     | `/categories?lang=en`                                                                                                                                                                             | 200    |
| `tags.json`                           | `/tags?per_page=5&lang=en`                                                                                                                                                                        | 200    |
| `seniorities.json`                    | `/seniorities?lang=en`                                                                                                                                                                            | 200    |
| `modalities.json`                     | `/modalities?lang=en`                                                                                                                                                                             | 200    |
| `feed.xml`                            | `https://www.getonbrd.com/jobs/feed.xml` (excerpt)                                                                                                                                                | 200    |

Job postings get unpublished over time, so the URLs in these files will stop working. That is
expected: fixtures are a snapshot.
