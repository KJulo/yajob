import { describe, expect, it } from 'vitest';

import { isJobSource, JOB_SOURCES } from './index.js';

describe('isJobSource', () => {
  it.each(JOB_SOURCES)('accepts %s', (source) => {
    expect(isJobSource(source)).toBe(true);
  });

  it.each(['', 'GetOnBrd', 'indeed'])('rejects %j', (value) => {
    expect(isJobSource(value)).toBe(false);
  });
});
