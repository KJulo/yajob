import { describe, expect, it } from 'vitest';

import { KeywordSchema, uniqueIgnoringCase } from './keyword.schema.js';

describe('KeywordSchema', () => {
  it('trims valid keywords', () => {
    expect(KeywordSchema.parse('  TypeScript  ')).toBe('TypeScript');
    expect(KeywordSchema.parse('C++')).toBe('C++');
    expect(KeywordSchema.parse('Go\r\n')).toBe('Go');
  });

  it.each([
    ['', 'A keyword cannot be empty.'],
    ['   ', 'A keyword cannot be empty.'],
    ['Go\tDev', 'A keyword cannot contain control characters.'],
    ['---', 'Keyword "---" has no letters or digits.'],
    // Aborts on punctuation-only without also emitting the length error.
    ['-'.repeat(120), `Keyword "${'-'.repeat(30)}" has no letters or digits.`],
    ['y'.repeat(101), `Keyword "${'y'.repeat(30)}…" is longer than 100 characters.`],
  ])('rejects invalid keyword %j', (input, message) => {
    const result = KeywordSchema.safeParse(input);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.map((issue) => issue.message)).toEqual([message]);
    }
  });
});

describe('uniqueIgnoringCase', () => {
  it('keeps the first spelling when keywords fold identically', () => {
    expect(
      uniqueIgnoringCase(['Front-end', 'front end', 'FRONT END', 'Práctica', 'Practica', 'React']),
    ).toEqual(['Front-end', 'Práctica', 'React']);
  });

  it('returns an empty array for empty input', () => {
    expect(uniqueIgnoringCase([])).toEqual([]);
  });
});
