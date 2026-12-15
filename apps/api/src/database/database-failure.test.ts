import { describe, expect, it } from 'vitest';

import { classifyDatabaseFailure, isDatabaseContention } from './database-failure.js';

describe('classifyDatabaseFailure', () => {
  it.each([
    [{ code: 'P1008' }, 'retryable'],
    [{ code: 'P2028' }, 'retryable'],
    [{ code: 'P2034' }, 'retryable'],
    [{ cause: { meta: { driverAdapterError: { code: 'SQLITE_BUSY' } } } }, 'retryable'],
    [{ extendedCode: 5 }, 'retryable'],
    [{ extendedCode: 6 }, 'retryable'],
    [{ code: 'SQLITE_READONLY_RECOVERY', extendedCode: 264 }, 'retryable'],
    [{ code: 'SQLITE_FULL' }, 'fatal'],
    [{ code: 'SQLITE_CORRUPT' }, 'fatal'],
    [{ code: 'P2002' }, 'other'],
    [new Error('ordinary'), 'other'],
  ] as const)('classifies %o as %s', (error, expected) => {
    expect(classifyDatabaseFailure(error)).toBe(expected);
  });
});

const contentionSamples = [
  { code: 'SQLITE_BUSY' },
  { code: 'SQLITE_LOCKED_SHAREDCACHE' },
  { message: 'database is locked' },
  { extendedCode: 5 },
  { extendedCode: 517 },
  { extendedCode: 6 },
  { code: 'P2034' },
  {
    code: 'P2028',
    message: 'Transaction API error: Unable to start a transaction in the given time.',
  },
  {
    code: 'P1008',
    meta: {
      driverAdapterError: {
        cause: {
          kind: 'SocketTimeout',
          originalCode: 'SQLITE_BUSY',
          originalMessage: 'database is locked',
        },
      },
    },
  },
];
const otherRetryableSamples = [
  { code: 'P1008' },
  { kind: 'SocketTimeout' },
  { code: 'P2028', message: 'Transaction already closed: ...' },
  { code: 'P2028', message: 'Transaction not found ...' },
];

describe('isDatabaseContention', () => {
  it.each(contentionSamples)('detects contention in %o', (error) => {
    expect(isDatabaseContention(error)).toBe(true);
    expect(classifyDatabaseFailure(error)).toBe('retryable');
  });
  it.each(otherRetryableSamples)(
    'does not call other retryable failures contention: %o',
    (error) => {
      expect(isDatabaseContention(error)).toBe(false);
      expect(classifyDatabaseFailure(error)).toBe('retryable');
    },
  );
  it.each([
    { code: 'SQLITE_READONLY_RECOVERY', extendedCode: 264 },
    { code: 'SQLITE_FULL' },
    new Error('ordinary'),
    { code: 'SQLITE_BUSY', cause: { code: 'SQLITE_CORRUPT' } },
  ])('does not report contention for %o', (error) => {
    expect(isDatabaseContention(error)).toBe(false);
  });
});
