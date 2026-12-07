/**
 * Query parameters whose values are logged as is: search terms and paging used by the job
 * sources. Every other value is replaced by `[REDACTED]`, so a future source that puts a key or
 * token in the query string cannot leak it into the logs.
 */
const SAFE_PARAMS = new Set([
  'q',
  'query',
  'keywords',
  'location',
  'geoid',
  'country_code',
  'lang',
  'page',
  'per_page',
  'start',
  'offset',
  'limit',
  'sort',
  'sortby',
  'f_tpr',
  'remote',
]);

export const REDACTED = '[REDACTED]';

/**
 * The URL as it may be logged: user info and fragment removed, and the value of every query
 * parameter outside a small allowlist of search and paging parameters replaced by `[REDACTED]`
 * (the parameter names stay, for debugging).
 */
export function redactUrl(url: URL | string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return REDACTED;
  }
  parsed.username = '';
  parsed.password = '';
  parsed.hash = '';
  for (const name of new Set(parsed.searchParams.keys())) {
    if (!SAFE_PARAMS.has(name.toLowerCase())) parsed.searchParams.set(name, REDACTED);
  }
  return parsed.toString();
}
