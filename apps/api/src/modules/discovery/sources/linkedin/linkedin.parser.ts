import {
  type EmploymentType,
  type FullJob,
  type JobDescription,
  type JobLocation,
  type JobSalary,
  jobSource,
  type NormalizedJob,
  type SalaryPeriod,
  type SeniorityLevel,
} from '@yajob/shared';
import { type CheerioAPI, load } from 'cheerio';

import {
  LINKEDIN_AUTHWALL_SELECTORS,
  LINKEDIN_DETAIL_SELECTORS,
  LINKEDIN_LISTING_SELECTORS,
} from './linkedin.selectors.js';

export const LINKEDIN_SOURCE = jobSource('linkedin');

const JOB_URN_PATTERN = /urn:li:jobPosting:(\d+)/;
const JOB_URL_ID_PATTERN = /(?:\/jobs\/view\/(?:.*-)?)(\d+)\/?$/;
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const AUTHWALL_PATH_PATTERN = /^\/(?:authwall|login|uas\/login|checkpoint|challenge)(?:\/|$)/i;
const AUTHWALL_TITLE_PATTERN = /\b(?:sign\s*in|log\s*in|authwall|security verification)\b/i;

/**
 * Curated unambiguous currency prefixes/symbols. Bare `$` and `¥` are intentionally excluded
 * because they are shared across multiple currencies and must never be guessed.
 */
const UNAMBIGUOUS_CURRENCY_PATTERNS: readonly (readonly [RegExp, string])[] = [
  [/\bUS\$|\bUSD\b/i, 'USD'],
  [/\bCA\$|\bCAD\b/i, 'CAD'],
  [/\bAU\$|\bAUD\b/i, 'AUD'],
  [/\bNZ\$|\bNZD\b/i, 'NZD'],
  [/\bSG\$|\bSGD\b/i, 'SGD'],
  [/\bHK\$|\bHKD\b/i, 'HKD'],
  [/\bR\$|\bBRL\b/i, 'BRL'],
  [/\bMX\$|\bMXN\b/i, 'MXN'],
  [/\bCL\$|\bCLP\b/i, 'CLP'],
  [/€|\bEUR\b/i, 'EUR'],
  [/£|\bGBP\b/i, 'GBP'],
  [/₹|\bINR\b/i, 'INR'],
  [/\bCHF\b/i, 'CHF'],
  [/\bJPY\b/i, 'JPY'],
  [/\bCNY\b/i, 'CNY'],
  [/\bPLN\b/i, 'PLN'],
  [/\bSEK\b/i, 'SEK'],
  [/\bNOK\b/i, 'NOK'],
  [/\bDKK\b/i, 'DKK'],
  [/\bARS\b/i, 'ARS'],
  [/\bCOP\b/i, 'COP'],
  [/\bPEN\b/i, 'PEN'],
  [/\bUYU\b/i, 'UYU'],
];

/**
 * Ambiguous currency symbols shared by multiple currencies. We never infer an ISO code from them,
 * but still track them as a tag so mixed-currency ranges (e.g. `$50,000/yr - €60,000/yr`) are
 * rejected instead of inheriting the other side's currency.
 */
const AMBIGUOUS_CURRENCY_SYMBOLS: readonly (readonly [RegExp, string])[] = [
  [/\$/, '$'],
  [/¥/, '¥'],
];

const SENIORITY_MAP: Readonly<Record<string, SeniorityLevel | null>> = {
  internship: 'entry',
  'entry level': 'entry',
  associate: 'junior',
  'mid-senior level': 'senior',
  director: 'lead',
  executive: 'executive',
  'not applicable': null,
};

const EMPLOYMENT_TYPE_MAP: Readonly<Record<string, EmploymentType | null>> = {
  'full-time': 'full_time',
  'part-time': 'part_time',
  contract: 'contract',
  temporary: 'temporary',
  internship: 'internship',
  volunteer: null,
  other: null,
};

export interface ParsedLinkedInListing {
  /** Normalized listing jobs parsed from the cards on this page. */
  readonly jobs: NormalizedJob[];
  /** Raw number of job cards found on the page (used to decide when pagination ends). */
  readonly cardCount: number;
}

/** Error thrown when a detail response does not contain valid expected LinkedIn job markup. */
export class LinkedInDetailParseError extends Error {
  override readonly name = 'LinkedInDetailParseError';
}

/** Builds the canonical, tracking-free LinkedIn job URL from a numeric job id. */
export function normalizeLinkedInJobUrl(externalId: string): string {
  return `https://www.linkedin.com/jobs/view/${externalId}`;
}

/**
 * Normalizes a LinkedIn company link: rewrites country subdomains (`cl.`, `de.`, `ch.`, …) to
 * `https://www.linkedin.com` and strips tracking query parameters (`trk`, `trkInfo`, …).
 */
export function normalizeLinkedInCompanyUrl(rawHref: string | undefined): string | null {
  const trimmed = rawHref?.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;

  const host = parsed.hostname.toLowerCase();
  if (host === 'linkedin.com' || host.endsWith('.linkedin.com')) {
    parsed.protocol = 'https:';
    parsed.hostname = 'www.linkedin.com';
    parsed.port = '';
    parsed.search = '';
    parsed.hash = '';
    if (parsed.pathname.length > 1 && parsed.pathname.endsWith('/')) {
      parsed.pathname = parsed.pathname.slice(0, -1);
    }
  }
  return parsed.toString();
}

/** Returns `true` when a final URL (after redirects) points to a LinkedIn authwall/login page. */
export function isLinkedInAuthwallUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  return AUTHWALL_PATH_PATTERN.test(parsed.pathname);
}

/**
 * Returns `true` when an HTML document looks like a LinkedIn authwall, login wall or checkpoint
 * rather than a job fragment. Callers only invoke this when expected job markup is absent.
 */
export function isLinkedInAuthwallHtml(html: string): boolean {
  const $ = load(html);
  if ($(LINKEDIN_AUTHWALL_SELECTORS.pageKeyMeta).length > 0) return true;
  if ($(LINKEDIN_AUTHWALL_SELECTORS.authwallForm).length > 0) return true;
  const title = collapseWhitespace($(LINKEDIN_AUTHWALL_SELECTORS.title).first().text());
  return title !== '' && AUTHWALL_TITLE_PATTERN.test(title);
}

/**
 * Parses LinkedIn's free-text location string into structured parts (best effort: last segment is
 * country; 2 segments → region + country; 3+ segments → city + region + country).
 */
export function parseLinkedInLocation(rawText: string | undefined): {
  locationRaw: string | null;
  locations: JobLocation[];
} {
  const locationRaw = collapseWhitespace(rawText ?? '');
  if (locationRaw === '') {
    return { locationRaw: null, locations: [] };
  }

  const parts = locationRaw
    .split(',')
    .map((part) => collapseWhitespace(part))
    .filter((part) => part !== '');

  if (parts.length === 0) {
    return { locationRaw, locations: [] };
  }
  if (parts.length === 1) {
    const only = parts[0];
    if (only === undefined || /^remote$/i.test(only)) {
      return { locationRaw, locations: [] };
    }
    return {
      locationRaw,
      locations: [{ city: null, region: null, country: only }],
    };
  }
  if (parts.length === 2) {
    const [region, country] = parts;
    return {
      locationRaw,
      locations: [{ city: null, region: region ?? null, country: country ?? null }],
    };
  }

  const city = parts[0] ?? null;
  const country = parts[parts.length - 1] ?? null;
  const region = parts.slice(1, -1).join(', ') || null;
  return {
    locationRaw,
    locations: [{ city, region, country }],
  };
}

/** Parses a `YYYY-MM-DD` listing card date into a midnight-UTC day-precision timestamp. */
export function parseLinkedInDate(datetimeAttr: string | undefined): NormalizedJob['published'] {
  const trimmed = datetimeAttr?.trim();
  if (!trimmed) return null;
  const match = ISO_DATE_PATTERN.exec(trimmed);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return { at: date, precision: 'day' };
}

/**
 * Parses LinkedIn's salary text (e.g. `€70,000.00/yr - €90,000.00/yr`). Preserves `raw` verbatim
 * (with whitespace normalized) and only populates `min`, `max`, `currency` and `period` when
 * unambiguous: `€` → `EUR`, `£` → `GBP`, bare `$` stays `null`.
 *
 * Ambiguous or conflicting inputs never emit partial/wrong bounds and instead keep `raw` with
 * `null` bounds, currency and period:
 * - Dot-grouped European amounts like `€70.000/yr` (a dot followed by 3+ digits) are rejected so
 *   they can never be misparsed as `70`.
 * - Ranges whose two sides disagree on currency (including bare `$` vs `€`) or period are rejected.
 */
export function parseLinkedInSalary(rawText: string | undefined): JobSalary | null {
  const raw = collapseWhitespace(rawText ?? '');
  if (raw === '') return null;

  const segments = raw
    .split(/(?:\s*[-–—]\s*|(?<!\bup)\s+\bto\b\s+)/i)
    .map((segment) => segment.trim())
    .filter((segment) => segment !== '');

  if (segments.length === 2 && segments[0] !== undefined && segments[1] !== undefined) {
    const left = parseSalaryPart(segments[0]);
    const right = parseSalaryPart(segments[1]);
    if (
      left.amount !== null &&
      right.amount !== null &&
      left.amount <= right.amount &&
      !hasConflict(left.currencyTag, right.currencyTag) &&
      !hasConflict(left.period, right.period)
    ) {
      return {
        raw,
        min: left.amount,
        max: right.amount,
        currency: left.currency ?? right.currency,
        period: left.period ?? right.period,
      };
    }
    return { raw, min: null, max: null, currency: null, period: null };
  }

  if (segments.length === 1 && segments[0] !== undefined) {
    const single = parseSalaryPart(segments[0]);
    if (single.amount !== null) {
      const isUpperBound = /\b(?:up to|max(?:imum)?)\b/i.test(raw);
      const isLowerBound = /\b(?:from|starting at|min(?:imum)?)\b/i.test(raw);
      return {
        raw,
        min: isUpperBound ? null : single.amount,
        max: isLowerBound ? null : single.amount,
        currency: single.currency,
        period: single.period,
      };
    }
  }

  return { raw, min: null, max: null, currency: null, period: null };
}

/** Parses LinkedIn's "Seniority level" criterion into `{ raw, level }`. */
export function parseLinkedInSeniority(rawText: string | undefined): NormalizedJob['seniority'] {
  const raw = collapseWhitespace(rawText ?? '');
  if (raw === '') return null;
  const level = SENIORITY_MAP[raw.toLowerCase()] ?? null;
  return { raw, level };
}

/** Parses LinkedIn's "Employment type" criterion into a normalized enum value or `null`. */
export function parseLinkedInEmploymentType(rawText: string | undefined): EmploymentType | null {
  const raw = collapseWhitespace(rawText ?? '');
  if (raw === '') return null;
  return EMPLOYMENT_TYPE_MAP[raw.toLowerCase()] ?? null;
}

/**
 * Parses a LinkedIn guest search listing HTML fragment (`/seeMoreJobPostings/search`).
 * Pure function; never touches recruiter or personal-data blocks.
 */
export function parseLinkedInListing(html: string): ParsedLinkedInListing {
  const $ = load(html);
  const cards = $(LINKEDIN_LISTING_SELECTORS.card);
  const jobs: NormalizedJob[] = [];

  cards.each((_index, element) => {
    const card = $(element);
    const job = parseListingCard(card);
    if (job !== null) {
      jobs.push(job);
    }
  });

  return { jobs, cardCount: cards.length };
}

/**
 * Parses a LinkedIn guest job detail HTML fragment (`/jobPosting/{id}`).
 * Returns a `FullJob` with `published: null` (a listing-only field preserved by `mergeJobDetail`)
 * and never extracts personal data (recruiter names, profile links or referral blocks).
 */
export function parseLinkedInDetail(html: string, requestedExternalId?: string): FullJob {
  const $ = load(html);

  const decoratedId = extractDecoratedJobId($);
  if (
    requestedExternalId !== undefined &&
    decoratedId !== null &&
    decoratedId !== requestedExternalId
  ) {
    throw new LinkedInDetailParseError(
      `Detail response id "${decoratedId}" does not match requested id "${requestedExternalId}".`,
    );
  }

  const linkHref = $(LINKEDIN_DETAIL_SELECTORS.jobLink).first().attr('href');
  const externalId = decoratedId ?? extractJobIdFromHref(linkHref) ?? requestedExternalId ?? null;
  const title = collapseWhitespace($(LINKEDIN_DETAIL_SELECTORS.title).first().text());

  const companyLink = $(LINKEDIN_DETAIL_SELECTORS.companyLink).first();
  const companyName =
    collapseWhitespace(companyLink.text()) ||
    collapseWhitespace($(LINKEDIN_DETAIL_SELECTORS.companyFallback).first().text());

  if (!externalId || title === '' || companyName === '') {
    throw new LinkedInDetailParseError(
      'Missing required fields (job id, title or company) in LinkedIn detail markup.',
    );
  }

  const companyUrl = normalizeLinkedInCompanyUrl(companyLink.attr('href'));
  const { locationRaw, locations } = parseLinkedInLocation(
    $(LINKEDIN_DETAIL_SELECTORS.location).first().text(),
  );
  const salary = parseLinkedInSalary($(LINKEDIN_DETAIL_SELECTORS.salary).first().text());
  const description = extractDescription($);
  const criteria = extractCriteria($);

  return {
    source: LINKEDIN_SOURCE,
    externalId,
    url: normalizeLinkedInJobUrl(externalId),
    detailLevel: 'full',
    title,
    company: {
      name: companyName,
      url: companyUrl,
    },
    locationRaw,
    locations,
    workMode: null,
    seniority: parseLinkedInSeniority(criteria.get('seniority level')),
    employmentType: parseLinkedInEmploymentType(criteria.get('employment type')),
    salary,
    description,
    tags: [],
    published: null,
  };
}

function parseListingCard(card: ReturnType<CheerioAPI>): NormalizedJob | null {
  const urn = card.attr(LINKEDIN_LISTING_SELECTORS.entityUrnAttr);
  const linkHref = card.find(LINKEDIN_LISTING_SELECTORS.jobLink).first().attr('href');
  const externalId = extractJobIdFromUrn(urn) ?? extractJobIdFromHref(linkHref);
  if (externalId === null) return null;

  const title =
    collapseWhitespace(card.find(LINKEDIN_LISTING_SELECTORS.title).first().text()) ||
    collapseWhitespace(card.find(LINKEDIN_LISTING_SELECTORS.titleFallback).first().text());
  if (title === '') return null;

  const companyLink = card.find(LINKEDIN_LISTING_SELECTORS.companyLink).first();
  const companyName =
    collapseWhitespace(companyLink.text()) ||
    collapseWhitespace(card.find(LINKEDIN_LISTING_SELECTORS.companySubtitle).first().text());
  if (companyName === '') return null;

  const companyUrl = normalizeLinkedInCompanyUrl(companyLink.attr('href'));
  const { locationRaw, locations } = parseLinkedInLocation(
    card.find(LINKEDIN_LISTING_SELECTORS.location).first().text(),
  );
  const published = parseLinkedInDate(
    card
      .find(LINKEDIN_LISTING_SELECTORS.postedTime)
      .first()
      .attr(LINKEDIN_LISTING_SELECTORS.postedTimeAttr),
  );
  const salary = parseLinkedInSalary(card.find(LINKEDIN_LISTING_SELECTORS.salary).first().text());

  return {
    source: LINKEDIN_SOURCE,
    externalId,
    url: normalizeLinkedInJobUrl(externalId),
    detailLevel: 'listing',
    title,
    company: {
      name: companyName,
      url: companyUrl,
    },
    locationRaw,
    locations,
    workMode: null,
    seniority: null,
    employmentType: null,
    salary,
    description: null,
    tags: [],
    published,
  };
}

function extractJobIdFromUrn(urn: string | undefined): string | null {
  if (!urn) return null;
  return JOB_URN_PATTERN.exec(urn)?.[1] ?? null;
}

function extractJobIdFromHref(href: string | undefined): string | null {
  if (!href) return null;
  let pathname: string;
  try {
    pathname = new URL(href, 'https://www.linkedin.com').pathname;
  } catch {
    return null;
  }
  return JOB_URL_ID_PATTERN.exec(pathname)?.[1] ?? null;
}

function extractDecoratedJobId($: CheerioAPI): string | null {
  const inner = $(LINKEDIN_DETAIL_SELECTORS.decoratedJobPostingId).first().html();
  if (!inner) return null;
  return /(\d+)/.exec(inner)?.[1] ?? null;
}

function extractDescription($: CheerioAPI): JobDescription | null {
  const markup = $(LINKEDIN_DETAIL_SELECTORS.descriptionMarkup).first();
  if (markup.length === 0) return null;

  const html = markup.html()?.trim() ?? '';
  const text = extractPlainTextFromHtml(html);

  const normalizedHtml = html === '' ? null : html;
  const normalizedText = text === '' ? null : text;
  if (normalizedHtml === null && normalizedText === null) return null;
  return { html: normalizedHtml, text: normalizedText };
}

function extractPlainTextFromHtml(rawHtml: string): string {
  if (rawHtml === '') return '';
  const $ = load(`<div>${rawHtml}</div>`);
  const root = $('div').first();
  root.find('br').replaceWith('\n');
  root.find('p, div, li, h1, h2, h3, h4, h5, h6, tr').each((_index, element) => {
    $(element).append('\n');
  });

  return root
    .text()
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t\f\v]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function extractCriteria($: CheerioAPI): Map<string, string> {
  const map = new Map<string, string>();
  $(LINKEDIN_DETAIL_SELECTORS.criteriaItems).each((_index, item) => {
    const label = collapseWhitespace(
      $(item).find(LINKEDIN_DETAIL_SELECTORS.criteriaLabel).first().text(),
    ).toLowerCase();
    const value = collapseWhitespace(
      $(item).find(LINKEDIN_DETAIL_SELECTORS.criteriaValue).first().text(),
    );
    if (label !== '' && value !== '') {
      map.set(label, value);
    }
  });
  return map;
}

interface ParsedSalaryPart {
  readonly amount: number | null;
  readonly currency: string | null;
  readonly currencyTag: string | null;
  readonly period: SalaryPeriod | null;
}

function parseSalaryPart(segment: string): ParsedSalaryPart {
  const { code: currency, tag: currencyTag } = detectCurrency(segment);
  const period = detectSalaryPeriod(segment);
  const amount = parseSalaryAmount(segment);
  return { amount, currency, currencyTag, period };
}

function detectCurrency(text: string): {
  readonly code: string | null;
  readonly tag: string | null;
} {
  for (const [pattern, code] of UNAMBIGUOUS_CURRENCY_PATTERNS) {
    if (pattern.test(text)) return { code, tag: code };
  }
  for (const [pattern, symbol] of AMBIGUOUS_CURRENCY_SYMBOLS) {
    if (pattern.test(text)) return { code: null, tag: symbol };
  }
  return { code: null, tag: null };
}

function detectSalaryPeriod(text: string): SalaryPeriod | null {
  if (/(?:\/\s*yr\b|\/\s*year\b|\b(?:per|a)\s+year\b|\bannually\b)/i.test(text)) {
    return 'year';
  }
  if (/(?:\/\s*mo\b|\/\s*month\b|\b(?:per|a)\s+month\b|\bmonthly\b)/i.test(text)) {
    return 'month';
  }
  if (/(?:\/\s*hr\b|\/\s*hour\b|\b(?:per|an)\s+hour\b|\bhourly\b)/i.test(text)) {
    return 'hour';
  }
  return null;
}

const SALARY_NUMBER_TOKEN_PATTERN = /(\d[\d,.]*\d|\d)([kK])?/g;
/**
 * Accepts comma-grouped integers (`100,000`) or ungrouped integers (`100000`) with at most 2
 * decimal digits (`.5`, `.00`). Rejects `.ddd` (e.g. European dot-grouped `70.000`) so ambiguous
 * thousands separators are never misparsed as small decimals.
 */
const VALID_SALARY_NUMBER_PATTERN = /^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?$/;

function parseSalaryAmount(text: string): number | null {
  const matches = [...text.matchAll(SALARY_NUMBER_TOKEN_PATTERN)];
  if (matches.length !== 1) return null;
  const match = matches[0];
  const rawNumber = match?.[1];
  if (!rawNumber || !VALID_SALARY_NUMBER_PATTERN.test(rawNumber)) return null;
  const numeric = Number(rawNumber.replace(/,/g, ''));
  if (!Number.isFinite(numeric) || numeric < 0) return null;
  const multiplier = match[2] !== undefined ? 1000 : 1;
  return numeric * multiplier;
}

function hasConflict<T>(left: T | null, right: T | null): boolean {
  return left !== null && right !== null && left !== right;
}

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}
