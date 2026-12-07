import { describe, expect, it } from 'vitest';
import { compileKeywordMatcher, normalizeKeywords } from './keyword-matcher.js';

describe('keyword matcher', () => {
  it('normalizes accents and hyphens', () => {
    expect(normalizeKeywords('Desarrollador Front-End')).toBe('desarrollador front end');
  });
  it('matches EN/ES synonyms and rejects exclusions on title only', () => {
    const match = compileKeywordMatcher({
      includeKeywords: ['frontend'],
      excludeKeywords: ['senior'],
    });
    expect(
      match({
        title: 'Desarrollador Front-End',
        tags: [],
        description: { text: 'Senior colleagues', html: null },
      }),
    ).toEqual({ matches: true, matchedKeywords: ['frontend'], relevanceScore: 1, excludedBy: [] });
    expect(
      match({ title: 'Senior React Developer', tags: [], description: null }).excludedBy,
    ).toEqual(['senior']);
  });
  it('uses whole words and lower weighted HTML and tag signals', () => {
    const match = compileKeywordMatcher(
      { includeKeywords: ['java', 'react'], excludeKeywords: [] },
      [],
    );
    expect(
      match({
        title: 'JavaScript engineer',
        tags: ['React'],
        description: { text: null, html: '<p>Java developer</p>' },
      }),
    ).toEqual({
      matches: true,
      matchedKeywords: ['java', 'react'],
      relevanceScore: 0.45,
      excludedBy: [],
    });
    expect(match({ title: 'JavaScript', tags: [], description: null }).matches).toBe(false);
  });
});
