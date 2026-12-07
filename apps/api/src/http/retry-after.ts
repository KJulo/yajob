import { MAX_HTTP_DELAY_MS } from '../config/http-schemas.js';

/** Longest `Retry-After` taken into account: 24 hours. A longer one is clamped to it. */
export const MAX_RETRY_AFTER_MS = MAX_HTTP_DELAY_MS;

/**
 * Parses a `Retry-After` header into a wait in milliseconds from `now`: either a number of
 * seconds or an HTTP date (RFC 9110, section 10.2.3). Returns `undefined` when it is missing or
 * invalid. A date in the past means no wait, and any wait is clamped to {@link MAX_RETRY_AFTER_MS},
 * so the result is always a finite number that makes a valid `Date`.
 */
export function parseRetryAfter(value: string | null, now: number): number | undefined {
  if (value === null) return undefined;
  const trimmed = value.trim();
  let waitMs: number;
  if (/^\d+$/.test(trimmed)) {
    // A huge number of seconds overflows to Infinity; Math.min clamps it like any other.
    waitMs = Number(trimmed) * 1000;
  } else {
    // Only accept something shaped like an HTTP date (letters + HH:MM:SS), so V8's permissive
    // Date.parse does not treat garbage like `'12'` or `'garbage 9999'` as a valid date.
    if (!/[a-z]/i.test(trimmed) || !/\d{2}:\d{2}:\d{2}/.test(trimmed)) return undefined;
    const date = Date.parse(trimmed);
    if (!Number.isFinite(date)) return undefined;
    waitMs = Math.max(0, date - now);
  }
  return Math.min(waitMs, MAX_RETRY_AFTER_MS);
}
