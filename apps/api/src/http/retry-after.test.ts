import { describe, expect, it } from 'vitest';

import { MAX_RETRY_AFTER_MS, parseRetryAfter } from './retry-after.js';

const NOW = Date.UTC(2026, 11, 7, 12, 0, 0);

describe('parseRetryAfter', () => {
  it.each([
    ['0', 0],
    ['2', 2000],
    [' 120 ', 120_000],
  ])('reads %j seconds', (value, expected) => {
    expect(parseRetryAfter(value, NOW)).toBe(expected);
  });

  it.each(['100000', '999999999999999', '9'.repeat(400)])(
    'clamps huge numeric value %j to 24 hours so retryAt is always a valid Date',
    (value) => {
      const waitMs = parseRetryAfter(value, NOW);
      expect(waitMs).toBe(MAX_RETRY_AFTER_MS);
      expect(Number.isNaN(new Date(NOW + (waitMs ?? 0)).getTime())).toBe(false);
    },
  );

  it('reads an HTTP date', () => {
    expect(parseRetryAfter('Mon, 07 Dec 2026 12:00:30 GMT', NOW)).toBe(30_000);
  });

  it('clamps a far-future HTTP date to 24 hours', () => {
    expect(parseRetryAfter('Fri, 31 Dec 9999 23:59:59 GMT', NOW)).toBe(MAX_RETRY_AFTER_MS);
  });

  it.each(['Mon, 07 Dec 2026 11:00:00 GMT', 'Thu, 01 Jan 1970 00:00:00 GMT'])(
    'treats past HTTP date %j as no wait',
    (value) => {
      expect(parseRetryAfter(value, NOW)).toBe(0);
    },
  );

  it.each([
    null,
    '',
    '   ',
    '-1',
    '-100',
    '1.5',
    'Infinity',
    '-Infinity',
    'NaN',
    '1e5',
    '1e400',
    'soon',
    '12 34',
    'garbage 9999',
  ])('ignores non-finite, negative or garbage value %j', (value) => {
    expect(parseRetryAfter(value, NOW)).toBeUndefined();
  });
});
