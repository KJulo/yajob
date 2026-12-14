import { describe, expect, it } from 'vitest';

import { collectList } from './parse-list.js';

describe('collectList', () => {
  it('splits on commas, trims and drops empty items', () => {
    expect(collectList(' React , ,Vue,')).toEqual(['React', 'Vue']);
  });

  it('appends to the values of earlier occurrences', () => {
    expect(collectList('c', collectList('a,b'))).toEqual(['a', 'b', 'c']);
  });

  it('keeps items that contain spaces', () => {
    expect(collectList('Frontend Developer,Desarrollador Frontend')).toEqual([
      'Frontend Developer',
      'Desarrollador Frontend',
    ]);
  });

  it('preserves leading and trailing Unicode invisible separators for downstream validation', () => {
    expect(collectList('\ufeffReact,Vue\u2028,\u2029')).toEqual([
      '\ufeffReact',
      'Vue\u2028',
      '\u2029',
    ]);
  });
});
