import { describe, expect, it } from 'vitest';

import { formatLocalDate, formatLocalDateTime } from './format-local-date.js';

describe('formatLocalDate', () => {
  it('zero-pads month, day and years below 1000', () => {
    expect(formatLocalDate(new Date(2026, 2, 5))).toBe('2026-03-05');
    const early = new Date(0);
    early.setFullYear(42, 0, 9);
    expect(formatLocalDate(early)).toBe('0042-01-09');
  });
});

describe('formatLocalDateTime', () => {
  it('formats local date and 24-hour time with zero-padding and no seconds', () => {
    expect(formatLocalDateTime(new Date(2026, 11, 22, 9, 5, 45))).toBe('2026-12-22 09:05');
    expect(formatLocalDateTime(new Date(2026, 2, 5, 19, 30, 59))).toBe('2026-03-05 19:30');
  });

  it('formats midnight as 00:00', () => {
    expect(formatLocalDateTime(new Date(2026, 0, 1, 0, 0, 30))).toBe('2026-01-01 00:00');
  });

  it('zero-pads years below 1000', () => {
    const early = new Date(0);
    early.setFullYear(42, 2, 5);
    early.setHours(7, 8, 9, 0);
    expect(formatLocalDateTime(early)).toBe('0042-03-05 07:08');

    const threeDigit = new Date(0);
    threeDigit.setFullYear(500, 10, 12);
    threeDigit.setHours(23, 59, 0, 0);
    expect(formatLocalDateTime(threeDigit)).toBe('0500-11-12 23:59');
  });
});
