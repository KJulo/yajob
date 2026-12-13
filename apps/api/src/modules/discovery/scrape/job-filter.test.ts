import type { SearchQuery } from '@yajob/shared';
import { describe, expect, it } from 'vitest';

import { fakeJob } from '../../../../test/fake-job-provider.js';
import { createJobFilter } from './job-filter.js';

const PROFILE = { includeKeywords: ['Frontend Developer'], excludeKeywords: ['Internship'] };
const QUERY: SearchQuery = {
  keywords: ['frontend developer'],
  location: null,
  workModes: [],
  postedWithinDays: null,
};

describe('createJobFilter', () => {
  it('accepts a matching job with the keyword results', () => {
    const filter = createJobFilter(PROFILE, QUERY, []);

    expect(filter(fakeJob('one'))).toEqual({
      accepted: true,
      match: {
        matches: true,
        matchedKeywords: ['Frontend Developer'],
        relevanceScore: 1,
        excludedBy: [],
      },
    });
  });

  it('rejects jobs without keywords or with an excluded keyword', () => {
    const filter = createJobFilter(PROFILE, QUERY, []);

    expect(filter(fakeJob('one', { title: 'Accountant', tags: [], description: null }))).toEqual({
      accepted: false,
      reason: 'keywords',
    });
    expect(filter(fakeJob('one', { title: 'Frontend Developer Internship' }))).toEqual({
      accepted: false,
      reason: 'keywords',
    });
  });

  it('rejects a known work mode outside the profile and keeps an unknown one', () => {
    const filter = createJobFilter(PROFILE, { ...QUERY, workModes: ['remote', 'hybrid'] }, []);

    expect(filter(fakeJob('one', { workMode: 'onsite' }))).toEqual({
      accepted: false,
      reason: 'work_mode',
    });
    expect(filter(fakeJob('one', { workMode: 'hybrid' })).accepted).toBe(true);
    expect(filter(fakeJob('one', { workMode: null })).accepted).toBe(true);
  });

  it('rejects jobs published too long ago and keeps undated ones', () => {
    const now = () => new Date('2026-12-10T00:00:00.000Z');
    const filter = createJobFilter(PROFILE, { ...QUERY, postedWithinDays: 7 }, [], now);

    const old = { at: new Date('2026-12-01T00:00:00.000Z'), precision: 'day' as const };
    const recent = { at: new Date('2026-12-05T00:00:00.000Z'), precision: 'day' as const };
    expect(filter(fakeJob('one', { published: old }))).toEqual({
      accepted: false,
      reason: 'posted_within',
    });
    expect(filter(fakeJob('one', { published: recent })).accepted).toBe(true);
    expect(filter(fakeJob('one', { published: null })).accepted).toBe(true);
  });

  it('uses start of UTC cutoff day for day-precision dates and exact cutoff for instants', () => {
    const now = () => new Date('2026-12-10T15:00:00.000Z');
    const filter = createJobFilter(PROFILE, { ...QUERY, postedWithinDays: 1 }, [], now);

    const yesterdayDay = { at: new Date('2026-12-09T00:00:00.000Z'), precision: 'day' as const };
    const twoDaysAgoDay = { at: new Date('2026-12-08T00:00:00.000Z'), precision: 'day' as const };
    const exactInstant = {
      at: new Date('2026-12-09T15:00:00.000Z'),
      precision: 'instant' as const,
    };
    const justBeforeInstant = {
      at: new Date('2026-12-09T14:59:59.999Z'),
      precision: 'instant' as const,
    };

    expect(filter(fakeJob('one', { published: yesterdayDay })).accepted).toBe(true);
    expect(filter(fakeJob('one', { published: twoDaysAgoDay }))).toEqual({
      accepted: false,
      reason: 'posted_within',
    });
    expect(filter(fakeJob('one', { published: exactInstant })).accepted).toBe(true);
    expect(filter(fakeJob('one', { published: justBeforeInstant }))).toEqual({
      accepted: false,
      reason: 'posted_within',
    });
  });

  describe('location', () => {
    const query = { ...QUERY, location: 'Chile' };

    it('matches the location text or places, ignoring case and accents', () => {
      const filter = createJobFilter(PROFILE, { ...QUERY, location: 'peru' }, []);

      expect(
        filter(
          fakeJob('one', {
            workMode: 'onsite',
            locationRaw: null,
            locations: [{ city: 'Lima', region: null, country: 'Perú' }],
          }),
        ).accepted,
      ).toBe(true);
      expect(
        filter(fakeJob('one', { workMode: 'onsite', locationRaw: 'Santiago, Chile' })),
      ).toEqual({ accepted: false, reason: 'location' });
    });

    it('matches a multi-part query against a single parsed place', () => {
      const filter = createJobFilter(PROFILE, { ...QUERY, location: 'Santiago, Chile' }, []);
      expect(
        filter(
          fakeJob('one', {
            workMode: 'onsite',
            locationRaw: null,
            locations: [{ city: 'Santiago', region: 'Región Metropolitana', country: 'Chile' }],
          }),
        ).accepted,
      ).toBe(true);
    });

    it('matches comma-less tokens across fields of a single place or raw location', () => {
      const filter = createJobFilter(PROFILE, { ...QUERY, location: 'Santiago Chile' }, []);
      expect(
        filter(
          fakeJob('one', {
            workMode: 'onsite',
            locationRaw: null,
            locations: [{ city: 'Santiago', region: 'Región Metropolitana', country: 'Chile' }],
          }),
        ).accepted,
      ).toBe(true);
      expect(
        filter(
          fakeJob('one', {
            workMode: 'onsite',
            locationRaw: 'Santiago, Santiago Metropolitan Region, Chile',
            locations: [],
          }),
        ).accepted,
      ).toBe(true);
    });

    it('keeps jobs without location data and remote jobs', () => {
      const filter = createJobFilter(PROFILE, query, []);

      expect(
        filter(fakeJob('one', { workMode: 'onsite', locationRaw: null, locations: [] })).accepted,
      ).toBe(true);
      expect(
        filter(
          fakeJob('one', {
            workMode: 'remote',
            locationRaw: null,
            locations: [{ city: null, region: 'Europe', country: null }],
          }),
        ).accepted,
      ).toBe(true);
    });

    it('is left to the source when it filters by location on its side', () => {
      const filter = createJobFilter(PROFILE, query, ['location']);

      expect(
        filter(fakeJob('one', { workMode: 'onsite', locationRaw: 'Lima, Peru', locations: [] }))
          .accepted,
      ).toBe(true);
    });
  });
});
