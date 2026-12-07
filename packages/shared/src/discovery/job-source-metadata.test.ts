import { describe, expect, it } from 'vitest';

import { jobSource } from './job-source.js';
import { type JobSourceMetadata, JobSourceMetadataSchema } from './job-source-metadata.js';

const metadata: JobSourceMetadata = {
  source: jobSource('getonbrd'),
  displayName: 'Get on Board',
  url: 'https://www.getonbrd.com',
  restriction: null,
  serverFilters: ['location'],
  staleAfterHours: 24,
};

describe('JobSourceMetadataSchema', () => {
  it('accepts an unrestricted source', () => {
    expect(JobSourceMetadataSchema.parse(metadata)).toEqual(metadata);
  });

  it('accepts a restricted source with its notice', () => {
    const restricted = {
      ...metadata,
      source: jobSource('linkedin'),
      restriction: { notice: 'LinkedIn forbids automated access.' },
      staleAfterHours: null,
    };

    expect(JobSourceMetadataSchema.parse(restricted)).toEqual(restricted);
  });

  it.each<[string, Partial<Record<keyof JobSourceMetadata, unknown>>]>([
    ['an invalid source id', { source: 'Get on Board' }],
    ['a missing attribution URL', { url: '' }],
    ['a restriction without a notice', { restriction: { notice: ' ' } }],
    ['an unknown filter', { serverFilters: ['salary'] }],
    ['a zero TTL', { staleAfterHours: 0 }],
  ])('rejects %s', (_, change) => {
    expect(JobSourceMetadataSchema.safeParse({ ...metadata, ...change }).success).toBe(false);
  });
});
