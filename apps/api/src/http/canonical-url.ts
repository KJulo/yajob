import { trimAsciiWhitespace } from './ascii-whitespace.js';

/**
 * Bump when canonicalization changes: old keys cannot match new keys and repair passes recompute them.
 * The version followed by ':' alone marks a URL with no canonical form; it never matches a lookup key.
 */
export const CANONICAL_URL_VERSION = 'v2';
export const CANONICAL_URL_NO_KEY = `${CANONICAL_URL_VERSION}:`;
/** Exclusive upper and inclusive lower bounds for keys of the given version. */
export function canonicalUrlVersionBounds(version = CANONICAL_URL_VERSION): {
  lower: string;
  upper: string;
} {
  const separator = ':';
  return {
    lower: `${version}${separator}`,
    upper: `${version}${String.fromCharCode(separator.charCodeAt(0) + 1)}`,
  };
}

/** Indexed ranges selecting null keys and keys outside the current version. */
export function staleCanonicalUrlConditions() {
  const { lower, upper } = canonicalUrlVersionBounds();
  return [
    { canonicalUrl: null },
    { canonicalUrl: { lt: lower } },
    { canonicalUrl: { gte: upper } },
  ];
}
export const LISTING_PATH_SEGMENTS = [
  'careers',
  'career',
  'jobs',
  'job',
  'empleos',
  'empleo',
  'trabajos',
  'trabajo',
  'vacantes',
  'vacancies',
  'openings',
  'positions',
  'join-us',
  'join',
  'work-with-us',
  'trabaja-con-nosotros',
] as const;

/** Tracking query parameters removed from the key on all paths (in addition to `utm_*`). */
export const TRACKING_QUERY_PARAMETERS = [
  'fbclid',
  'gclid',
  'gbraid',
  'wbraid',
  'dclid',
  'msclkid',
  'yclid',
  'twclid',
  'ttclid',
  'li_fat_id',
  'igshid',
  'mc_cid',
  'mc_eid',
  '_hsenc',
  '_hsmi',
  'mkt_tok',
  '_ga',
  '_gl',
  'trk',
  'trackingid',
  'refid',
  'gh_src',
  'lever-source',
  'lever-via',
  'lever-origin',
] as const;

/** Query parameters retained in the key but ignored when deciding whether a listing anchor identifies a job. */
export const LISTING_IGNORED_QUERY_PARAMETERS = ['lang', 'locale', 'hl', 'ref', 'source'] as const;

/**
 * Listing filter query parameters retained in the key without dropping a listing anchor.
 * Matched on the decoded lowercased parameter name with one trailing `[]` removed.
 */
export const LISTING_FILTER_QUERY_PARAMETERS = [
  'department',
  'departments',
  'dept',
  'team',
  'teams',
  'location',
  'locations',
  'office',
  'offices',
  'city',
  'country',
  'region',
  'remote',
  'workplace',
  'workplacetype',
  'workplace_type',
  'commitment',
  'type',
  'employment_type',
  'employmenttype',
  'category',
  'categories',
  'level',
  'seniority',
  'q',
  'query',
  'search',
  'keyword',
  'keywords',
  'page',
  'sort',
  'filter',
] as const;

/** Generic navigation and section anchors that do not identify a job. */
export const LISTING_NOISE_ANCHORS = [
  '',
  'apply',
  'top',
  'main',
  'main-content',
  'content',
  'contenido',
  'inicio',
  'header',
  'footer',
  'nav',
  'skip',
  'about',
  'contact',
  'contacto',
  'pricing',
  'team',
  'equipo',
  'blog',
  'nosotros',
  'jobs',
  'careers',
  'open-positions',
  'open-roles',
  'positions',
  'openings',
  'benefits',
  'beneficios',
  'features',
  'vacantes',
  'empleos',
  'perks',
  'perks-and-benefits',
  'values',
  'valores',
  'culture',
  'cultura',
  'faq',
  'faqs',
  'life',
  'mission',
  'vision',
  'our-team',
  'about-us',
  'sobre-nosotros',
  'quienes-somos',
  'why-us',
  'why-join-us',
  'why-work-with-us',
  'hiring-process',
  'how-we-hire',
  'process',
  'proceso',
  'locations',
  'offices',
  'departments',
  'testimonials',
  'ventajas',
  'overview',
  'search',
  'filters',
  'results',
  'all-jobs',
  'current-openings',
  'job-openings',
  'open-jobs',
  'roles',
  'opportunities',
  'oportunidades',
  'ofertas',
  'vacancies',
] as const;

function decodedLowercase(value: string): string {
  try {
    return decodeURIComponent(value).toLowerCase();
  } catch {
    return value.toLowerCase();
  }
}

function normalizeEscapes(value: string): string {
  return value.replace(/%[0-9a-f]{2}/gi, (escape) => {
    const character = String.fromCharCode(parseInt(escape.slice(1), 16));
    return /^[A-Za-z0-9._~-]$/.test(character) ? character : escape.toUpperCase();
  });
}

/**
 * Canonical comparison URL; stored URLs remain unchanged.
 * - Tracking query parameters (`utm_*` and `TRACKING_QUERY_PARAMETERS`) are removed on all paths.
 * - Route fragments (`#/...` and `#!...`) are always preserved.
 * - On the root path or a listing path (`LISTING_PATH_SEGMENTS`), a plain anchor is kept when
 *   every remaining non-empty query parameter is ignored (`LISTING_IGNORED_QUERY_PARAMETERS`) or
 *   a listing filter (`LISTING_FILTER_QUERY_PARAMETERS`, matching after removing one trailing `[]`),
 *   and the fragment is not a navigation/section anchor (`LISTING_NOISE_ANCHORS`).
 * - Any other non-empty query parameter (job IDs or unknown parameters) drops the listing anchor,
 *   and plain anchors on non-listing paths are always dropped.
 */
export function canonicalJobUrl(text: string): string | null {
  let url: URL;
  try {
    url = new URL(trimAsciiWhitespace(text));
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  url.username = '';
  url.password = '';
  const segments = url.search
    .slice(1)
    .split('&')
    .filter((segment) => {
      const name = decodedLowercase(segment.split('=', 1)[0] ?? '');
      return (
        !name.startsWith('utm_') && !(TRACKING_QUERY_PARAMETERS as readonly string[]).includes(name)
      );
    });
  url.search = normalizeEscapes(segments.join('&'));
  url.pathname = normalizeEscapes(url.pathname);
  if (url.pathname.length > 1 && url.pathname.endsWith('/'))
    url.pathname = url.pathname.slice(0, -1);
  const fragment = normalizeEscapes(url.hash.slice(1).split(':~:', 1)[0] ?? '');
  if (fragment.startsWith('/') || fragment.startsWith('!')) {
    url.hash = fragment;
  } else {
    const last = url.pathname.split('/').filter(Boolean).at(-1) ?? '';
    let decoded = last;
    try {
      decoded = decodeURIComponent(last);
    } catch {
      /* Keep the raw segment. */
    }
    const listing =
      url.pathname === '/' ||
      (LISTING_PATH_SEGMENTS as readonly string[]).includes(decoded.toLowerCase());
    const hasIdentifyingQuery = segments.some((segment) => {
      if (!segment) return false;
      const name = decodedLowercase(segment.split('=', 1)[0] ?? '');
      if ((LISTING_IGNORED_QUERY_PARAMETERS as readonly string[]).includes(name)) return false;
      const filterName = name.endsWith('[]') ? name.slice(0, -2) : name;
      return !(LISTING_FILTER_QUERY_PARAMETERS as readonly string[]).includes(filterName);
    });
    const noise = (LISTING_NOISE_ANCHORS as readonly string[]).includes(decodedLowercase(fragment));
    url.hash = fragment && !hasIdentifyingQuery && listing && !noise ? fragment : '';
  }
  return url.href;
}

export function canonicalJobUrlKey(text: string): string | null {
  const canonical = canonicalJobUrl(text);
  return canonical === null ? null : `${CANONICAL_URL_VERSION}:${canonical}`;
}
