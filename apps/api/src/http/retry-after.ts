/**
 * Parses a `Retry-After` header into a wait in milliseconds from `now`: either a number of
 * seconds or an HTTP date (RFC 9110, section 10.2.3). Returns `undefined` when it is missing or
 * invalid. A date in the past means no wait.
 */
export function parseRetryAfter(value: string | null, now: number): number | undefined {
  if (value === null) return undefined;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  // Only accept something that looks like a date, so `Date.parse('12')` and friends do not count.
  if (!/[a-z]/i.test(trimmed)) return undefined;
  const date = Date.parse(trimmed);
  if (Number.isNaN(date)) return undefined;
  return Math.max(0, date - now);
}
