# LinkedIn fixtures

HTML fragments from LinkedIn's public `jobs-guest` endpoints, for
[`../../linkedin.md`](../../linkedin.md). Future provider tests can parse them without network
access.

**The markup is real, the job content is not.** The structure was captured on **2026-12-03** from
one residential IP in Chile, without a login and without sending cookies, with
`Accept-Language: en-US,en;q=0.9`. Then every job-content value was replaced with synthetic data
(see [What was edited](#what-was-edited)). No real job data is committed here: LinkedIn is an
[opt-in restricted source](../../../../CONTRIBUTING.md#opt-in-restricted-sources), and the
[fixture rules](../../../../CONTRIBUTING.md#fixtures) forbid redistributing a source's job data.

The files are excluded from Prettier (`.prettierignore`), so the markup stays as LinkedIn served it
apart from the edits below.

| File                                                     | Captured from (`https://www.linkedin.com/jobs-guest/jobs/api`)                    | Status |
| -------------------------------------------------------- | --------------------------------------------------------------------------------- | ------ |
| `2026-12-03-search-frontend-developer-chile-start0.html` | `/seeMoreJobPostings/search?keywords=Frontend%20Developer&location=Chile&start=0` | 200    |
| `2026-12-03-job-posting-1000000011-with-salary.html`     | `/jobPosting/{jobId}` (salary range, offsite apply, "Over 200 applicants")        | 200    |
| `2026-12-03-job-posting-1000000007-with-recruiter.html`  | `/jobPosting/{jobId}` (Easy Apply, "message the job poster" block)                | 200    |

The file names use the synthetic job IDs. The recruiter fixture is the detail page of the 7th card
in the listing (job `1000000007`), as in the original capture.

## What was edited

Markup, attribute names, classes and element order are unchanged, so every selector in
`linkedin.md` still matches. Only values were replaced:

- **Job content (all synthetic):**
  - Company names, company slugs (in `/company/…` links) and public company IDs
    (`facetCurrentCompany`) → fictional companies (`Acme Digital`, `Fixturely, Inc.`,
    `Fixture AI`, …) and IDs `2000000007` and `2000000011`.
  - Job IDs → `1000000001` … `1000000010` in the listing (in card order) and `1000000011` for the
    salary fixture, everywhere they appear: `data-entity-urn`, URL paths, URL-encoded redirects
    and `#decoratedJobPostingId`. URL slugs are rebuilt from the fake title and company the same way
    LinkedIn builds them, including percent-encoded characters (`%2B`, `%23`, `%E2%80%93`, `%C2%B7`).
  - Job titles → similar fake titles, in the same languages and with the same punctuation.
  - Descriptions → short neutral text that keeps the HTML structure: `<strong>`, `<br>`, `<p>`
    and `<ul>`/`<li>` lists.
  - Salary → `€70,000.00/yr - €90,000.00/yr`, in the same format. Applicant count → `42 applicants`
    (the "Over 200 applicants" bucket is kept).
  - Company logos (`media.licdn.com` signed URLs) → `https://media.example.invalid/company-logo/…`.
  - Kept as captured: locations, posting dates and relative times (including the listing's
    non-chronological order), benefit badges, criteria values (seniority, employment type,
    industries), LinkedIn's static UI assets (`static.licdn.com`) and the `trk` values, which are
    static control names.
- **Recruiter (personal data):** in the recruiter fixture, the job poster's name is replaced with
  `Redacted Recruiter` and the profile slug with `redacted-recruiter`. The avatar `img` only points
  to LinkedIn's generic ghost image, so there is no profile photo URL.
- **Per-request identifiers:** replaced with deterministic synthetic placeholders.
  - `data-reference-id`, the `refId` URL param and `<code id="referenceId">` →
    `fixtureRefId0000000001==`, `…0002==`, `…0003==`. The same value is used wherever the original
    was the same (all ten listing cards share one).
  - `data-tracking-id` and the `trackingId` URL param → `fixtureTrkId0000000001==` … `…0011==`,
    one per card or button, matching between the attribute and the card's link.
  - `loginCsrfParam` (sign-in form CSRF token) → `00000000-0000-4000-8000-000000000001` and `…0002`.

The links in these files point to postings and companies that do not exist.
