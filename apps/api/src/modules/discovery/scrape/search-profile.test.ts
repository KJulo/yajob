import { describe, expect, it } from 'vitest';

import type { SearchProfile } from '../../../database/index.js';
import {
  buildSearchQuery,
  InvalidSearchProfileError,
  parseSearchProfile,
} from './search-profile.js';

function row(overrides: Partial<SearchProfile> = {}): SearchProfile {
  return {
    id: 'profile-1',
    name: 'Frontend',
    includeKeywords: ['Frontend Developer'],
    excludeKeywords: ['Internship'],
    location: null,
    workModes: ['remote'],
    createdAt: new Date('2026-12-01T00:00:00.000Z'),
    updatedAt: new Date('2026-12-01T00:00:00.000Z'),
    ...overrides,
  };
}

describe('parseSearchProfile', () => {
  it('validates the JSON columns and trims the location', () => {
    expect(parseSearchProfile(row({ location: '  Chile ' }))).toEqual({
      id: 'profile-1',
      name: 'Frontend',
      includeKeywords: ['Frontend Developer'],
      excludeKeywords: ['Internship'],
      location: 'Chile',
      workModes: ['remote'],
    });
    expect(parseSearchProfile(row({ location: '   ' })).location).toBeNull();
  });

  it('rejects malformed columns', () => {
    expect(() => parseSearchProfile(row({ includeKeywords: 'react' }))).toThrow(
      InvalidSearchProfileError,
    );
    expect(() => parseSearchProfile(row({ workModes: ['anywhere'] }))).toThrow(
      InvalidSearchProfileError,
    );
  });
});

describe('buildSearchQuery', () => {
  it('expands the include keywords and copies the filters', () => {
    const query = buildSearchQuery(parseSearchProfile(row({ location: 'Chile' })));

    expect(query).toMatchObject({
      location: 'Chile',
      workModes: ['remote'],
      postedWithinDays: null,
    });
    expect(query.keywords).toEqual(
      expect.arrayContaining([
        'frontend developer',
        'front end developer',
        'desarrollador frontend',
      ]),
    );
  });

  it('refuses a profile without include keywords', () => {
    expect(() =>
      buildSearchQuery(parseSearchProfile(row({ includeKeywords: ['  ', '!!'] }))),
    ).toThrow(InvalidSearchProfileError);
  });
});
