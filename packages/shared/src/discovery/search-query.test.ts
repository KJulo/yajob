import { describe, expect, it } from 'vitest';

import { type SearchQuery, SearchQuerySchema } from './search-query.js';

const query: SearchQuery = {
  keywords: ['frontend', 'desarrollador frontend'],
  location: 'Chile',
  workModes: ['remote', 'hybrid'],
  postedWithinDays: 1,
};

describe('SearchQuerySchema', () => {
  it('accepts a query', () => {
    expect(SearchQuerySchema.parse(query)).toEqual(query);
  });

  it('accepts a query with no filters', () => {
    const open = { keywords: ['react'], location: null, workModes: [], postedWithinDays: null };

    expect(SearchQuerySchema.parse(open)).toEqual(open);
  });

  it.each<[string, Partial<Record<keyof SearchQuery, unknown>>]>([
    ['no keywords', { keywords: [] }],
    ['a blank keyword', { keywords: ['  '] }],
    ['an empty location', { location: '' }],
    ['an unknown work mode', { workModes: ['anywhere'] }],
    ['a zero-day window', { postedWithinDays: 0 }],
  ])('rejects %s', (_, change) => {
    expect(SearchQuerySchema.safeParse({ ...query, ...change }).success).toBe(false);
  });
});
