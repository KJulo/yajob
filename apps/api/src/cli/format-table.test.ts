import { describe, expect, it } from 'vitest';

import { formatTable, sanitizeTerminalCell } from './format-table.js';

describe('sanitizeTerminalCell', () => {
  it('keeps family emoji ZWJ sequences and variation selectors intact', () => {
    const family = '👨\u200D👩\u200D👧';
    expect(sanitizeTerminalCell(`${family} Family Co`)).toBe(`${family} Family Co`);
    expect(sanitizeTerminalCell('I ❤\uFE0F TS')).toBe('I ❤\uFE0F TS');
  });

  it('keeps Persian ZWNJ and Hindi ZWJ/ZWNJ shaping characters intact', () => {
    const persian = 'برنامه\u200Cنویس';
    const hindiZwj = 'क\u094D\u200Dष';
    const hindiZwnj = 'क\u094D\u200Cष';

    expect(sanitizeTerminalCell(persian)).toBe(persian);
    expect(sanitizeTerminalCell(hindiZwj)).toBe(hindiZwj);
    expect(sanitizeTerminalCell(hindiZwnj)).toBe(hindiZwnj);
  });

  it('strips C0/C1 controls after collapsing CR/LF/TAB into spaces', () => {
    expect(sanitizeTerminalCell('\u001b[31mHello\tWorld\r\nNext\u0007\u009b2J\u007f')).toBe(
      '[31mHello World Next2J',
    );
  });

  it('turns VT, FF, NEL, U+2028 and U+2029 into spaces instead of gluing words or passing through', () => {
    expect(sanitizeTerminalCell('One\vTwo\fThree\u0085Four\u2028Five\u2029Six')).toBe(
      'One Two Three Four Five Six',
    );
    expect(sanitizeTerminalCell('\u2028Start\v\f\u0085\u2028\u2029End\u2029')).toBe('Start End');
  });

  it('strips bidi embeddings, overrides, isolates and directional marks', () => {
    const allBidi = '\u061C\u200E\u200F\u202A\u202B\u202C\u202D\u202E\u2066\u2067\u2068\u2069';
    expect(sanitizeTerminalCell(`Safe${allBidi}Text`)).toBe('SafeText');
  });

  it('strips soft hyphens, tag characters and all other Unicode format characters besides ZWJ/ZWNJ', () => {
    const otherCf =
      '\u00AD\u180E\u200B\u2060\u2061\u2064\u206A\u206F\uFEFF\uFFF9\uFFFB\u{E0001}\u{E0041}\u{E007F}';
    expect(sanitizeTerminalCell(`Foo${otherCf}Bar`)).toBe('FooBar');
  });

  it('normalizes NFD accents to NFC and trims surrounding whitespace', () => {
    expect(sanitizeTerminalCell('  Pra\u0301ctica  ')).toBe('Práctica');
  });
});

describe('formatTable', () => {
  it('pads every column to its widest cell', () => {
    expect(
      formatTable([
        ['SOURCE', 'STATUS'],
        ['getonbrd', 'enabled'],
        ['x', 'disabled'],
      ]),
    ).toEqual(['SOURCE    STATUS', 'getonbrd  enabled', 'x         disabled']);
  });

  it('leaves no trailing whitespace when the last cells are empty', () => {
    expect(
      formatTable([
        ['a', 'long', ''],
        ['bb', '', ''],
      ]),
    ).toEqual(['a   long', 'bb']);
  });

  it('returns no lines for no rows', () => {
    expect(formatTable([])).toEqual([]);
  });

  it('aligns CJK, emoji, Hindi, Persian ZWNJ and combining-mark rows with ASCII rows', () => {
    const family = '👨\u200D👩\u200D👧';
    expect(
      formatTable([
        ['TITLE', 'COMPANY', 'SOURCE'],
        ['Senior Dev', 'Acme', 'getonbrd'],
        ['中文開発', `${family} Co`, 'linkedin'],
        ['می\u200Cخواهم', 'Pra\u0301ctica', 'getonbrd'],
        ['हिन्दी', '🚀 Labs x\u0301', 'linkedin'],
      ]),
    ).toEqual([
      'TITLE       COMPANY    SOURCE',
      'Senior Dev  Acme       getonbrd',
      `中文開発    ${family} Co      linkedin`,
      'می\u200Cخواهم     Práctica   getonbrd',
      'हिन्दी       🚀 Labs x\u0301  linkedin',
    ]);
  });

  it('sanitizes controls, soft hyphens, TABs and Unicode line breaks in every cell before measuring', () => {
    expect(
      formatTable([
        ['NAME', 'INCLUDE', 'LOCATION'],
        ['Soft\u00ADHyphen', 'foo\tbar', 'A\vB\fC\u0085D'],
        ['\u001b[31mRed\u202E', 'line1\u2028line2', 'para1\u2029para2'],
        ['Plain', 'short', 'ok'],
      ]),
    ).toEqual([
      'NAME        INCLUDE      LOCATION',
      'SoftHyphen  foo bar      A B C D',
      '[31mRed     line1 line2  para1 para2',
      'Plain       short        ok',
    ]);
  });
});
