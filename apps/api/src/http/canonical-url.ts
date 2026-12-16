import { trimAsciiWhitespace } from './ascii-whitespace.js';

/** Bump when canonicalization changes: old keys cannot match new keys and repair passes recompute them. */
export const CANONICAL_URL_VERSION = 'v1';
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

function normalizeEscapes(value: string): string {
  return value.replace(/%[0-9a-f]{2}/gi, (escape) => {
    const character = String.fromCharCode(parseInt(escape.slice(1), 16));
    return /^[A-Za-z0-9._~-]$/.test(character) ? character : escape.toUpperCase();
  });
}

/** Canonical comparison URL; stored URLs remain unchanged. */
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
      let decoded = name;
      try {
        decoded = decodeURIComponent(name);
      } catch {
        /* Keep the raw name. */
      }
      return !decoded.toLowerCase().startsWith('utm_');
    });
  url.search = normalizeEscapes(segments.join('&'));
  url.pathname = normalizeEscapes(url.pathname);
  if (url.pathname.length > 1 && url.pathname.endsWith('/'))
    url.pathname = url.pathname.slice(0, -1);
  const fragment = url.hash.slice(1).split(':~:', 1)[0] ?? '';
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
    url.hash = fragment && !url.search && listing ? fragment : '';
  }
  return url.href;
}

export function canonicalJobUrlKey(text: string): string | null {
  const canonical = canonicalJobUrl(text);
  return canonical === null ? null : `${CANONICAL_URL_VERSION}:${canonical}`;
}
