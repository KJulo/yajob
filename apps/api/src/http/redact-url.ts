/** Query parameter names whose values must never reach the logs. */
const SENSITIVE_PARAM =
  /(key|token|secret|passw|pwd|auth|session|sig|signature|credential|code|ticket|csrf)/i;

export const REDACTED = '[REDACTED]';

/**
 * The URL as it may be logged: user info and fragment removed, and the values of query parameters
 * that look sensitive (`api_key`, `token`, `signature`…) replaced by `[REDACTED]`. Today's sources
 * need no secrets, but a future one might put an API key in the query string.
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
    if (SENSITIVE_PARAM.test(name)) parsed.searchParams.set(name, REDACTED);
  }
  return parsed.toString();
}
