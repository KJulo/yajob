# LinkedIn fixtures

Responses from LinkedIn's public `jobs-guest` endpoints, **captured on 2026-12-03** for
[`../../linkedin.md`](../../linkedin.md). Future provider tests can parse them without network
access.

They were fetched from one residential IP in Chile, without a login and without sending cookies,
with `Accept-Language: en-US,en;q=0.9`. The files are raw HTML fragments and are excluded from
Prettier (`.prettierignore`), so the markup stays as LinkedIn served it except for the edits below.

| File                                                     | Request (`https://www.linkedin.com/jobs-guest/jobs/api`)                          | Status |
| -------------------------------------------------------- | --------------------------------------------------------------------------------- | ------ |
| `2026-12-03-search-frontend-developer-chile-start0.html` | `/seeMoreJobPostings/search?keywords=Frontend%20Developer&location=Chile&start=0` | 200    |
| `2026-12-03-job-posting-4492735110-with-salary.html`     | `/jobPosting/4492735110` (salary range, offsite apply)                            | 200    |
| `2026-12-03-job-posting-4496942008-with-recruiter.html`  | `/jobPosting/4496942008` (Easy Apply, "message the job poster" block)             | 200    |

## What was edited

- **Recruiter (personal data):** in the `4496942008` fixture, the job poster's name is replaced
  with `Redacted Recruiter` and the profile slug with `redacted-recruiter`. The avatar `img` only
  points to LinkedIn's generic ghost image, so there is no profile photo URL.
- **Per-request identifiers:** replaced with deterministic synthetic placeholders. The attribute
  names and the structure are unchanged, so every selector in `linkedin.md` still matches.
  - `data-reference-id`, the `refId` URL param and `<code id="referenceId">` →
    `fixtureRefId0000000001==`, `…0002==`, `…0003==`. The same value is used wherever the original
    was the same (all ten listing cards share one).
  - `data-tracking-id` and the `trackingId` URL param → `fixtureTrkId0000000001==` … `…0011==`,
    one per card or button, matching between the attribute and the card's link.
  - `loginCsrfParam` (sign-in form CSRF token) → `00000000-0000-4000-8000-000000000001` and `…0002`.

Nothing else was changed. Company names, job titles, descriptions, company logo URLs and public
company IDs are public job data and were kept. The `trk` values are static control names, not
identifiers, and were kept too.

Job postings get unpublished over time, so the URLs in these files will stop working. That is
expected: fixtures are a snapshot.
