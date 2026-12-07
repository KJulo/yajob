import {
  type FullJob,
  jobSource,
  type NormalizedJob,
  NormalizedJobSchema,
  type SearchQuery,
} from '@yajob/shared';
import { describe, expect, it } from 'vitest';

import {
  fakeJob,
  FakeJobProvider,
  fakeListing,
  searchContext,
} from '../../../../test/fake-job-provider.js';
import { consumeSearch } from './consume-search.js';
import { mergeJobDetail } from './merge-job-detail.js';

const LINKEDIN = jobSource('linkedin');
const QUERY: SearchQuery = {
  keywords: ['frontend'],
  location: null,
  workModes: [],
  postedWithinDays: null,
};

describe('mergeJobDetail', () => {
  it('preserves listing-only fields such as LinkedIn published date when merging a listing and its detail', () => {
    const published = { at: new Date('2026-11-17T00:00:00.000Z'), precision: 'day' as const };
    const listing: NormalizedJob = {
      source: LINKEDIN,
      externalId: '1000000011',
      url: 'https://www.linkedin.com/jobs/view/1000000011',
      detailLevel: 'listing',
      title: 'Frontend Developer',
      company: { name: 'Example Corp', url: 'https://www.linkedin.com/company/example-corp' },
      locationRaw: 'Santiago, Chile',
      locations: [{ city: 'Santiago', region: null, country: 'Chile' }],
      workMode: null,
      seniority: null,
      employmentType: null,
      salary: null,
      description: null,
      tags: [],
      published,
    };
    const detail: FullJob = {
      source: LINKEDIN,
      externalId: '1000000011',
      url: 'https://www.linkedin.com/jobs/view/1000000011',
      detailLevel: 'full',
      title: 'Senior Frontend Developer',
      company: { name: 'Example Corp', url: null },
      locationRaw: 'Santiago, Santiago Metropolitan Region, Chile',
      locations: [{ city: 'Santiago', region: 'Santiago Metropolitan Region', country: 'Chile' }],
      workMode: null,
      seniority: { raw: 'Mid-Senior level', level: 'senior' },
      employmentType: 'full_time',
      salary: {
        raw: '€70,000.00/yr - €90,000.00/yr',
        min: 70_000,
        max: 90_000,
        currency: 'EUR',
        period: 'year',
      },
      description: { html: '<p>Build UIs.</p>', text: 'Build UIs.' },
      tags: [],
      published: null,
    };

    const merged = mergeJobDetail(listing, detail);

    expect(NormalizedJobSchema.parse(merged)).toEqual(merged);
    expect(merged).toEqual({
      ...detail,
      company: { name: 'Example Corp', url: 'https://www.linkedin.com/company/example-corp' },
      published,
    });
  });

  it('preserves stored listing-only fields when refreshing a stored full job via fetchDetail', () => {
    const published = { at: new Date('2026-11-17T00:00:00.000Z'), precision: 'day' as const };
    const stored = fakeJob(LINKEDIN, {
      externalId: '1000000011',
      title: 'Frontend Developer',
      description: { html: '<p>Old description</p>', text: 'Old description' },
      published,
    });
    const refreshedDetail = fakeJob(LINKEDIN, {
      externalId: '1000000011',
      title: 'Staff Frontend Developer',
      description: { html: '<p>Updated description</p>', text: 'Updated description' },
      published: null,
    });

    const merged = mergeJobDetail(stored, refreshedDetail);

    expect(merged.title).toBe('Staff Frontend Developer');
    expect(merged.description).toEqual({
      html: '<p>Updated description</p>',
      text: 'Updated description',
    });
    expect(merged.published).toEqual(published);
  });

  it('prefers detail values over base values whenever detail populates them', () => {
    const base = fakeJob(LINKEDIN, {
      externalId: 'job-1',
      url: 'https://www.linkedin.com/jobs/view/job-1',
      title: 'Old title',
      company: { name: 'Old Co', url: 'https://www.linkedin.com/company/old-co' },
      locationRaw: 'Old City',
      locations: [{ city: 'Old City', region: null, country: 'Chile' }],
      workMode: 'onsite',
      seniority: { raw: 'Junior', level: 'junior' },
      employmentType: 'contract',
      salary: { raw: '$1000', min: 1000, max: null, currency: null, period: null },
      description: { html: '<p>Old</p>', text: 'Old' },
      tags: ['old-tag'],
      published: { at: new Date('2026-11-01T00:00:00.000Z'), precision: 'day' },
    });
    const detail = fakeJob(LINKEDIN, {
      externalId: 'job-1',
      url: 'https://www.linkedin.com/jobs/view/job-1-canonical',
      title: 'New title',
      company: { name: 'New Co', url: 'https://www.linkedin.com/company/new-co' },
      locationRaw: 'Berlin, Germany',
      locations: [{ city: 'Berlin', region: null, country: 'Germany' }],
      workMode: 'remote',
      seniority: { raw: 'Senior', level: 'senior' },
      employmentType: 'full_time',
      salary: { raw: '€80,000/yr', min: 80_000, max: 80_000, currency: 'EUR', period: 'year' },
      description: { html: '<p>New</p>', text: null },
      tags: ['react', 'typescript'],
      published: { at: new Date('2026-11-02T14:30:00.000Z'), precision: 'instant' },
    });

    const merged = mergeJobDetail(base, detail);

    expect(merged).toEqual(detail);
    // Composite objects are replaced whole (never mixing `detail.description.html` with `base.description.text`).
    expect(merged.description).toEqual({ html: '<p>New</p>', text: null });
  });

  it('preserves base values for every nullable or list field omitted by detail', () => {
    const base = fakeJob(LINKEDIN, {
      externalId: 'job-1',
      company: { name: 'Example Corp', url: 'https://www.linkedin.com/company/example' },
      locationRaw: 'Santiago, Chile',
      locations: [{ city: 'Santiago', region: null, country: 'Chile' }],
      workMode: 'hybrid',
      seniority: { raw: 'Senior', level: 'senior' },
      employmentType: 'full_time',
      salary: { raw: '€70,000/yr', min: 70_000, max: null, currency: 'EUR', period: 'year' },
      description: { html: '<p>Base</p>', text: 'Base' },
      tags: ['react'],
      published: { at: new Date('2026-11-17T00:00:00.000Z'), precision: 'day' },
    });
    const sparseDetail: FullJob = {
      source: LINKEDIN,
      externalId: 'job-1',
      url: 'https://www.linkedin.com/jobs/view/job-1',
      detailLevel: 'full',
      title: 'Updated Title',
      company: { name: 'Example Corp', url: null },
      locationRaw: null,
      locations: [],
      workMode: null,
      seniority: null,
      employmentType: null,
      salary: null,
      description: null,
      tags: [],
      published: null,
    };

    expect(mergeJobDetail(base, sparseDetail)).toEqual({
      ...base,
      url: 'https://www.linkedin.com/jobs/view/job-1',
      title: 'Updated Title',
    });
  });

  it('rejects merging jobs with different sources or external ids', () => {
    const base = fakeJob('linkedin', { externalId: '100' });

    expect(() => mergeJobDetail(base, fakeJob('getonbrd', { externalId: '100' }))).toThrow(
      /Cannot merge detail/,
    );
    expect(() => mergeJobDetail(base, fakeJob('linkedin', { externalId: '200' }))).toThrow(
      /Cannot merge detail/,
    );
  });

  it('returns an independent copy without mutating base or detail', () => {
    const base = fakeListing(
      fakeJob(LINKEDIN, {
        externalId: 'job-1',
        tags: ['react'],
        published: { at: new Date('2026-11-17T00:00:00.000Z'), precision: 'day' },
      }),
    );
    const detail = fakeJob(LINKEDIN, {
      externalId: 'job-1',
      tags: [],
      published: null,
    });

    const merged = mergeJobDetail(base, detail);
    merged.tags.push('mutated');
    const firstLocation = merged.locations[0];
    expect(firstLocation).toBeDefined();
    if (firstLocation !== undefined) {
      firstLocation.city = 'Mutated';
    }
    expect(merged.published).not.toBeNull();
    merged.published?.at.setUTCFullYear(2099);

    expect(base.tags).toEqual(['react']);
    expect(detail.locations[0]?.city).toBe('Santiago');
    expect(base.published?.at.toISOString()).toBe('2026-11-17T00:00:00.000Z');
  });

  it('completes a two-phase FakeJobProvider listing without dropping its published date', async () => {
    const full = fakeJob(LINKEDIN, {
      externalId: '1000000011',
      published: { at: new Date('2026-11-17T00:00:00.000Z'), precision: 'day' },
    });
    const listing = fakeListing(full);
    const detailWithoutDate: FullJob = { ...full, published: null };
    const provider = new FakeJobProvider({
      source: LINKEDIN,
      jobs: [listing],
      details: { [full.externalId]: detailWithoutDate },
    });

    const listings: NormalizedJob[] = [];
    const outcome = await consumeSearch(provider.search(QUERY, searchContext()), (job) => {
      listings.push(job);
    });
    expect(outcome).toEqual({ complete: true });
    const firstListing = listings[0];
    expect(firstListing).toBeDefined();
    if (firstListing === undefined) {
      return;
    }

    const fetched = await provider.fetchDetail(firstListing.externalId);
    expect(fetched.status).toBe('found');
    if (fetched.status !== 'found') {
      return;
    }

    const merged = mergeJobDetail(firstListing, fetched.job);
    expect(merged).toEqual(full);
  });
});
