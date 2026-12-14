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

  it('trims items with long inner whitespace runs in linear time', () => {
    const item = `a${' '.repeat(100_000)}b`;
    const startedAt = performance.now();
    expect(collectList(` ${item} ,x`)).toEqual([item, 'x']);
    expect(performance.now() - startedAt).toBeLessThan(1000);
  });

  it('matches the previous regex trimming for NBSP, ideographic space, tabs and empty items', () => {
    const oldTrim = (value: string): string[] =>
      value
        .split(',')
        .map((item) => item.replace(/^[\p{Zs}\t\r\n]+|[\p{Zs}\t\r\n]+$/gu, ''))
        .filter((item) => item !== '');
    for (const input of [
      '\u00a0a\u00a0,\u3000b c\u3000',
      '\t\tgo\t,\r\n,\n rust \r',
      ',,\u00a0, \u3000\t,',
      '\u2003x\u00a0y\u2003,\ufeffz\v',
      '',
    ]) {
      expect(collectList(input)).toEqual(oldTrim(input));
    }
  });
});
