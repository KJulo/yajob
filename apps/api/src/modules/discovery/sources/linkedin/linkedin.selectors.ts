/**
 * Every CSS selector and HTML attribute used to parse LinkedIn's public `jobs-guest` HTML
 * fragments. Kept in a single file so markup changes from LinkedIn can be fixed in one place.
 *
 * Verified against the synthetic fixtures in `docs/sources/fixtures/linkedin/` (captured
 * 2026-12-03, documented in `docs/sources/linkedin.md`).
 */

/** Selectors for `/jobs-guest/jobs/api/seeMoreJobPostings/search` listing fragments. */
export const LINKEDIN_LISTING_SELECTORS = {
  /** Root element of one job card inside the flat `<li>` list. */
  card: 'li > div.job-search-card',
  /** Attribute on the card root holding `urn:li:jobPosting:<id>`. */
  entityUrnAttr: 'data-entity-urn',
  /** Full-card link whose `href` ends with `-<id>` (fallback for job id). */
  jobLink: 'a.base-card__full-link',
  /** Job title heading on the card. */
  title: 'h3.base-search-card__title',
  /** Fallback job title inside the screen-reader span of the full-card link. */
  titleFallback: 'a.base-card__full-link > span.sr-only',
  /** Company subtitle element (fallback text when the company has no link). */
  companySubtitle: 'h4.base-search-card__subtitle',
  /** Company anchor inside the subtitle (holds company name and URL). */
  companyLink:
    'h4.base-search-card__subtitle a.hidden-nested-link, h4.base-search-card__subtitle a',
  /** Free-text job location on the card. */
  location: 'span.job-search-card__location',
  /**
   * Publication date element. Matches both `job-search-card__listdate` and
   * `job-search-card__listdate--new` (do not filter by class).
   */
  postedTime: '.base-search-card__metadata time[datetime]',
  /** Attribute on the `time` element holding the `YYYY-MM-DD` publication date. */
  postedTimeAttr: 'datetime',
  /** Optional salary text shown on cards in some markets. */
  salary: '.job-search-card__salary-info',
} as const;

/** Selectors for `/jobs-guest/jobs/api/jobPosting/{id}` detail fragments. */
export const LINKEDIN_DETAIL_SELECTORS = {
  /** Hidden `<code>` element holding the posting id inside an HTML comment (`<!--"123"-->`). */
  decoratedJobPostingId: 'code#decoratedJobPostingId',
  /** Job title heading on the top card. */
  title: 'h2.top-card-layout__title, h2.topcard__title',
  /** Canonical-ish posting link on the top card (fallback for job id). */
  jobLink: 'a.topcard__link',
  /** Company anchor on the top card (holds company name and URL). */
  companyLink: 'a.topcard__org-name-link',
  /** Fallback company text when the top card has no company link. */
  companyFallback: '.topcard__flavor-row:first-child .topcard__flavor:first-child',
  /** Free-text job location on the top card. */
  location: '.topcard__flavor-row:first-child .topcard__flavor--bullet',
  /** Salary range text inside the optional compensation section. */
  salary: 'section.compensation .compensation__salary, div.salary',
  /** Full rich-text job description markup. */
  descriptionMarkup: '.description__text .show-more-less-html__markup',
  /** Key/value criteria items (Seniority level, Employment type, Job function, Industries). */
  criteriaItems: 'ul.description__job-criteria-list > li.description__job-criteria-item',
  /** Criterion label inside a criteria item. */
  criteriaLabel: 'h3.description__job-criteria-subheader',
  /** Criterion value inside a criteria item. */
  criteriaValue: 'span.description__job-criteria-text',
} as const;

/**
 * Selectors for detecting full-page LinkedIn authwalls, login pages and checkpoints returned with an
 * HTTP 200. Only checked when expected job markup is absent (valid detail fragments include a
 * hidden `.contextual-sign-in-modal` login form that must not trigger a false positive).
 */
export const LINKEDIN_AUTHWALL_SELECTORS = {
  /** Page key metadata tags LinkedIn sets on authwall and checkpoint pages. */
  pageKeyMeta:
    'meta[name="pageKey"][content*="auth_wall"], meta[name="pageKey"][content*="authwall"], meta[name="pageKey"][content*="checkpoint"]',
  /** Standalone authwall/login forms (never the detail modal). */
  authwallForm:
    '.authwall-join-form, form.login__form, form[action*="/uas/login-submit"], form[action*="/checkpoint/"]',
  /** Page title checked for login/verification copy when a full HTML document is returned. */
  title: 'title',
} as const;
