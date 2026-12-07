import { describe, expect, expectTypeOf, it } from 'vitest';

import { jobSource } from './job-source.js';
import {
  type FullJob,
  type JobLocation,
  type NormalizedJob,
  NormalizedJobSchema,
} from './normalized-job.js';

// A GetOnBrd-like job, with every field filled.
const fullJob: FullJob = {
  source: jobSource('getonbrd'),
  externalId: 'react-js-engineer-techcom-remote',
  url: 'https://sandbox.getonbrd.dev/jobs/react-js-engineer-techcom-remote',
  detailLevel: 'full',
  title: 'React/JS Engineer',
  company: { name: 'Techcom', url: 'https://sandbox.getonbrd.dev/companies/techcom' },
  locationRaw: null,
  locations: [{ city: null, region: 'South America', country: null }],
  workMode: 'remote',
  seniority: { raw: 'Senior', level: 'senior' },
  employmentType: 'full_time',
  salary: { raw: null, min: 2000, max: 2600, currency: null, period: null },
  description: { html: '<p>Familiarity with Linux.</p>', text: null },
  tags: ['Agile', 'Linux'],
  published: { at: new Date('2026-03-22T20:00:39.000Z'), precision: 'instant' },
};

// A LinkedIn-like listing card: only what the search result shows.
const listingJob: NormalizedJob = {
  source: jobSource('linkedin'),
  externalId: '1000000011',
  url: 'https://www.linkedin.com/jobs/view/1000000011',
  detailLevel: 'listing',
  title: 'Frontend Developer',
  company: { name: 'Example Corp', url: null },
  locationRaw: 'Santiago, Santiago Metropolitan Region, Chile',
  locations: [{ city: 'Santiago', region: 'Santiago Metropolitan Region', country: 'Chile' }],
  workMode: null,
  seniority: null,
  employmentType: null,
  salary: null,
  description: null,
  tags: [],
  published: { at: new Date('2026-11-17T00:00:00.000Z'), precision: 'day' },
};

describe('NormalizedJobSchema', () => {
  it.each([
    ['a full job', fullJob],
    ['a listing job', listingJob],
  ])('accepts %s', (_, job) => {
    expect(NormalizedJobSchema.parse(job)).toEqual(job);
  });

  it.each<[string, Partial<NormalizedJob>]>([
    ['an invalid source id', { source: 'Get On Board' as NormalizedJob['source'] }],
    ['an empty external id', { externalId: ' ' }],
    ['a relative URL', { url: '/jobs/1' }],
    ['a non-HTTP URL', { url: 'ftp://example.com/jobs/1' }],
    ['a location with no level', { locations: [{ city: null, region: null, country: null }] }],
    [
      'a salary with nothing in it',
      { salary: { raw: null, min: null, max: null, currency: null, period: null } },
    ],
    [
      'a salary with min above max',
      { salary: { raw: null, min: 3000, max: 2000, currency: null, period: null } },
    ],
    [
      'a currency that is not ISO 4217',
      { salary: { raw: '$100', min: 100, max: null, currency: '$', period: null } },
    ],
    ['an empty description', { description: { html: null, text: null } }],
    [
      'a day-precision date that is not midnight UTC',
      { published: { at: new Date('2026-11-17T03:00:00.000Z'), precision: 'day' } },
    ],
  ])('rejects %s', (_, change) => {
    expect(NormalizedJobSchema.safeParse({ ...fullJob, ...change }).success).toBe(false);
  });

  it('requires every field, with `null` for unknown values', () => {
    const withoutWorkMode: Partial<FullJob> = { ...fullJob };
    delete withoutWorkMode.workMode;

    expect(NormalizedJobSchema.safeParse(withoutWorkMode).success).toBe(false);
    expectTypeOf<NormalizedJob['workMode']>().toEqualTypeOf<
      'onsite' | 'hybrid' | 'remote' | null
    >();
    expectTypeOf<JobLocation>().toEqualTypeOf<{
      city: string | null;
      region: string | null;
      country: string | null;
    }>();
  });

  it('types a full job by its detail level', () => {
    expectTypeOf<FullJob['detailLevel']>().toEqualTypeOf<'full'>();
    expectTypeOf(listingJob).not.toExtend<FullJob>();
  });
});
