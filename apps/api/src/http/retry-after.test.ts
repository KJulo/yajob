import { describe, expect, it } from 'vitest';

import { parseRetryAfter } from './retry-after.js';

const NOW = Date.UTC(2026, 11, 7, 12, 0, 0);

describe('parseRetryAfter', () => {
  it.each([
    ['0', 0],
    ['2', 2000],
    [' 120 ', 120_000],
  ])('reads %j seconds', (value, expected) => {
    expect(parseRetryAfter(value, NOW)).toBe(expected);
  });

  it('reads an HTTP date', () => {
    expect(parseRetryAfter('Mon, 07 Dec 2026 12:00:30 GMT', NOW)).toBe(30_000);
  });

  it('treats a date in the past as no wait', () => {
    expect(parseRetryAfter('Mon, 07 Dec 2026 11:00:00 GMT', NOW)).toBe(0);
  });

  it.each([null, '', '-1', '1.5', 'soon', '12 34'])('ignores %j', (value) => {
    expect(parseRetryAfter(value, NOW)).toBeUndefined();
  });
});
