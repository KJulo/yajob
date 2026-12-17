import { describe, expect, it } from 'vitest';

import {
  escapeTerminalText,
  hasControlChars,
  hasUnsafeTextChars,
  trimAsciiWhitespace,
} from './unsafe-chars.js';

describe('hasUnsafeTextChars', () => {
  it.each([
    ['NUL', 'a\u0000b'],
    ['TAB', 'a\tb'],
    ['LF', 'a\nb'],
    ['CR', 'a\rb'],
    ['ESC', 'a\u001bb'],
    ['DEL', 'a\u007fb'],
    ['NEL (C1)', 'a\u0085b'],
    ['CSI (C1)', 'a\u009bb'],
    ['APC (C1)', 'a\u009fb'],
    ['Soft Hyphen U+00AD', 'a\u00adb'],
    ['Combining Grapheme Joiner U+034F', 'a\u034fb'],
    ['Arabic Letter Mark U+061C', 'a\u061cb'],
    ['Hangul Choseong Filler U+115F', 'a\u115fb'],
    ['Hangul Jungseong Filler U+1160', 'a\u1160b'],
    ['Khmer Vowel Inherent Aq U+17B4', 'a\u17b4b'],
    ['Khmer Vowel Inherent Aa U+17B5', 'a\u17b5b'],
    ['Mongolian Vowel Separator U+180E', 'a\u180eb'],
    ['Zero Width Space U+200B', 'a\u200bb'],
    ['LRM U+200E', 'a\u200eb'],
    ['RLM U+200F', 'a\u200fb'],
    ['Line Separator U+2028', 'a\u2028b'],
    ['Paragraph Separator U+2029', 'a\u2029b'],
    ['Bidi LRE U+202A', 'a\u202ab'],
    ['Bidi RLO U+202E', 'a\u202eb'],
    ['Word Joiner U+2060', 'a\u2060b'],
    ['Invisible operator U+2061', 'a\u2061b'],
    ['Invisible operator U+2064', 'a\u2064b'],
    ['Bidi LRI U+2066', 'a\u2066b'],
    ['Bidi RLI U+2067', 'a\u2067b'],
    ['Bidi FSI U+2068', 'a\u2068b'],
    ['Bidi PDI U+2069', 'a\u2069b'],
    ['Hangul Filler U+3164', 'a\u3164b'],
    ['BOM U+FEFF', 'a\ufeffb'],
    ['Halfwidth Hangul Filler U+FFA0', 'a\uffa0b'],
    ['Language Tag U+E0001', 'a\u{e0001}b'],
    ['Tag Space U+E0020', 'a\u{e0020}b'],
    ['Tag Latin Capital A U+E0041', 'a\u{e0041}b'],
    ['Cancel Tag U+E007F', 'a\u{e007f}b'],
  ])('detects %s', (_label, value) => {
    expect(hasUnsafeTextChars(value)).toBe(true);
  });

  it.each([
    ['plain ASCII', 'Frontend Developer (C++ / C#)'],
    ['quotes and backslashes', 'My "Dev" \\Profile'],
    ['accents and combining marks', 'Práctica e\u0301'],
    ['CJK and Hindi', '中文開発 हिन्दी'],
    ['emoji ZWJ sequence', '👩‍💻 Jobs'],
    ['ZWNJ U+200C', 'برنامه\u200cنویس'],
    ['variation selector U+FE0F', '❤\ufe0f TS'],
  ])('allows %s', (_label, value) => {
    expect(hasUnsafeTextChars(value)).toBe(false);
  });
});

describe('escapeTerminalText', () => {
  it('escapes BMP controls and invisible characters as \\uXXXX', () => {
    expect(escapeTerminalText('Bad\u001b\u009b\u00ad\u202e\u200b\u034f\u3164\u17b4Name')).toBe(
      'Bad\\u001b\\u009b\\u00ad\\u202e\\u200b\\u034f\\u3164\\u17b4Name',
    );
  });

  it('escapes non-BMP tag characters as \\u{XXXXX}', () => {
    expect(escapeTerminalText('Tag\u{e0001}\u{e0041}\u{e007f}End')).toBe(
      'Tag\\u{e0001}\\u{e0041}\\u{e007f}End',
    );
  });

  it('leaves printable text, quotes, backslashes, and joiners unchanged', () => {
    expect(escapeTerminalText('My "Dev" \\Profile 👩‍💻 A\u200cB')).toBe(
      'My "Dev" \\Profile 👩‍💻 A\u200cB',
    );
  });
});

describe('hasControlChars', () => {
  it('detects C0/DEL/C1 controls while ignoring non-control invisible characters', () => {
    expect(hasControlChars('a\tb')).toBe(true);
    expect(hasControlChars('a\u001bb')).toBe(true);
    expect(hasControlChars('a\u009bb')).toBe(true);
    expect(hasControlChars('a\u200bb')).toBe(false);
    expect(hasControlChars('a\u202eb')).toBe(false);
    expect(hasControlChars('a\u{e0041}b')).toBe(false);
  });
});

describe('trimAsciiWhitespace', () => {
  it('trims surrounding ASCII space/tab/CR/LF while preserving leading/trailing U+FEFF, U+2028, and U+2029', () => {
    expect(trimAsciiWhitespace(' \t\r\nReact\r\n\t ')).toBe('React');
    expect(trimAsciiWhitespace('\fReact\f')).toBe('React');
    expect(hasUnsafeTextChars(trimAsciiWhitespace('\fReact\f'))).toBe(false);
    expect(hasUnsafeTextChars(trimAsciiWhitespace('React\fDeveloper'))).toBe(true);
    expect(trimAsciiWhitespace(' \ufeffReact ')).toBe('\ufeffReact');
    expect(trimAsciiWhitespace('React\u2028')).toBe('React\u2028');
    expect(trimAsciiWhitespace('\u2029React')).toBe('\u2029React');
  });
});
