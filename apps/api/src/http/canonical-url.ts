import { trimAsciiWhitespace } from './ascii-whitespace.js';

/**
 * Bump when canonicalization changes: old keys cannot match new keys and repair passes recompute them.
 * The version followed by ':' alone marks a URL with no canonical form; it never matches a lookup key.
 */
export const CANONICAL_URL_VERSION = 'v1';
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

/** Query parameters retained in the key but ignored when deciding whether a listing anchor identifies a job. */
export const LISTING_IGNORED_QUERY_PARAMETERS = [
  'lang',
  'locale',
  'hl',
  'ref',
  'source',
  'gh_src',
] as const;
/** Generic navigation anchors that do not identify a job. */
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
 * Canonical comparison URL; stored URLs remain unchanged. Listing anchors identify a job only
 * when no identifying query parameters remain and the fragment is not a navigation anchor.
 * Any non-ignored query parameter drops the anchor, so different jobs on that listing share a key
 * and a second application can be reported as a duplicate.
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
      const name = segment.split('=', 1)[0] ?? '';
      return !decodedLowercase(name).startsWith('utm_');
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
      return !(LISTING_IGNORED_QUERY_PARAMETERS as readonly string[]).includes(name);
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

/**
 * `url LIKE prefix%` patterns that cover every stored URL whose canonical key may equal the key of
 * `text`, for rows whose stored key is missing or from an older version. Each path (as parsed and
 * as canonicalized) is cut before its first `%` or `~`, where escaped and unescaped spellings of
 * the same path diverge, and is listed with and without the scheme's default port. Callers must
 * still compare canonical keys: the prefixes over-match.
 */
export function staleJobUrlPrefixes(text: string): string[] {
  const canonical = canonicalJobUrl(text);
  if (canonical === null) return [];
  let parsed: URL;
  try {
    parsed = new URL(trimAsciiWhitespace(text));
  } catch {
    return [];
  }
  const prefixes = new Set<string>();
  for (const pathname of [parsed.pathname, new URL(canonical).pathname]) {
    const cut = pathname.search(/[%~]/);
    let path = cut === -1 ? pathname : pathname.slice(0, cut);
    if (path.length > 1 && path.endsWith('/') && cut === -1) path = path.slice(0, -1);
    prefixes.add(`${parsed.origin}${path}`);
    if (!parsed.port)
      prefixes.add(`${parsed.origin}:${parsed.protocol === 'https:' ? '443' : '80'}${path}`);
  }
  return [...prefixes];
}
