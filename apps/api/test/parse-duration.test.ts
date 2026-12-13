import { describe, expect, it } from 'vitest';
import { parseDuration } from '../src/cli/parse-duration.js';
describe('parseDuration', () => {
  it.each([
    ['30m', 1800000],
    ['24h', 86400000],
    ['7d', 604800000],
    ['2w', 1209600000],
  ])('parses %s', (text, ms) => {
    expect(parseDuration(text)).toBe(ms);
  });
  it.each(['', '0h', '1.5h', '-1d', '1s', ' 1d', '999999999999999999999w'])(
    'rejects %s',
    (text) => {
      expect(() => parseDuration(text)).toThrow();
    },
  );
});
