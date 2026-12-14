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
    ['Go\tDev', 'A keyword cannot contain invisible or control characters.'],
    ['Go\u202eDev', 'A keyword cannot contain invisible or control characters.'],
    ['Go\u200bDev', 'A keyword cannot contain invisible or control characters.'],
    ['Go\u2066Dev', 'A keyword cannot contain invisible or control characters.'],
    ['Go\u2069Dev', 'A keyword cannot contain invisible or control characters.'],
    ['Go\u2028Dev', 'A keyword cannot contain invisible or control characters.'],
    ['\ufeffGo', 'A keyword cannot contain invisible or control characters.'],
    ['Go\ufeff', 'A keyword cannot contain invisible or control characters.'],
    ['\u2028Go', 'A keyword cannot contain invisible or control characters.'],
    ['Go\u2029', 'A keyword cannot contain invisible or control characters.'],
    ['Go\u034fDev', 'A keyword cannot contain invisible or control characters.'],
    ['Go\u115fDev', 'A keyword cannot contain invisible or control characters.'],
    ['Go\u1160Dev', 'A keyword cannot contain invisible or control characters.'],
    ['Go\u3164Dev', 'A keyword cannot contain invisible or control characters.'],
    ['Go\u17b4Dev', 'A keyword cannot contain invisible or control characters.'],
    ['Go\u17b5Dev', 'A keyword cannot contain invisible or control characters.'],
    ['Go\u{e0041}Dev', 'A keyword cannot contain invisible or control characters.'],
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
