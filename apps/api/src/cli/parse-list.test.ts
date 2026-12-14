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

  it('strips leading and trailing ASCII whitespace and Unicode space separators in one pass', () => {
    expect(collectList('a,\u00a0b')).toEqual(['a', 'b']);
    expect(collectList('React,\u3000')).toEqual(['React']);
    expect(collectList('hybrid,\u00a0\tremote')).toEqual(['hybrid', 'remote']);
    expect(collectList(' \u00a0Go\u3000 , \u2003Rust\u00a0 ')).toEqual(['Go', 'Rust']);
  });

  it('preserves leading and trailing Unicode invisible separators and VT/FF for downstream validation', () => {
    expect(collectList('\ufeffReact,Vue\u2028,\u2029,Go\v,\fRust')).toEqual([
      '\ufeffReact',
      'Vue\u2028',
      '\u2029',
      'Go\v',
      '\fRust',
    ]);
  });
});
