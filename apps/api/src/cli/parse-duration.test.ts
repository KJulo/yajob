import { describe, expect, it } from 'vitest';

import { CliError } from './cli-error.js';
import { parseDuration } from './parse-duration.js';

describe('parseDuration', () => {
  it.each([
    ['1m', 60_000],
    ['30m', 30 * 60_000],
    ['24h', 24 * 3_600_000],
    ['7d', 7 * 86_400_000],
    ['2w', 2 * 7 * 86_400_000],
    [' 7d ', 7 * 86_400_000],
  ])('parses %s to %d ms', (input, expected) => {
    expect(parseDuration(input)).toBe(expected);
  });

  it.each([
    '',
    '   ',
    '0m',
    '0d',
    '-7d',
    '+7d',
    '1.5d',
    '7',
    'd',
    '7s',
    '7y',
    '7M',
    '7D',
    '1d2h',
    '07d',
    'abc',
  ])('rejects invalid duration %j with a CliError', (input) => {
    expect(() => parseDuration(input)).toThrow(CliError);
    expect(() => parseDuration(input)).toThrow(/Invalid duration/);
  });

  it('escapes unsafe input in errors', () => {
    expect(() => parseDuration('7d\u001b')).toThrow('Invalid duration "7d\\u001b"');
  });

  it('rejects oversized durations that would overflow Date math', () => {
    expect(() => parseDuration('999999999w')).toThrow(CliError);
    expect(() => parseDuration('999999999w')).toThrow(/too large/);
  });
});
