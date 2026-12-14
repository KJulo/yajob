import { describe, expect, it } from 'vitest';

import { classifyDatabaseFailure } from './database-failure.js';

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
