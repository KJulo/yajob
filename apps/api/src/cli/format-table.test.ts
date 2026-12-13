import { describe, expect, it } from 'vitest';

import { displayWidth } from './display-width.js';
import { formatTable } from './format-table.js';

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

  it('aligns CJK, emoji, combining mark and ZWNJ rows with ASCII rows by display width', () => {
    const family = '👨\u200D👩\u200D👧';
    const lines = formatTable([
      ['TITLE', 'COMPANY', 'SOURCE'],
      ['Senior Dev', 'Acme', 'getonbrd'],
      ['日本語開発', `${family} Co`, 'linkedin'],
      ['می\u200Cخواهم', 'Pra\u0301ctica', 'getonbrd'],
      ['soft\u00ADware', '🚀 Labs', 'linkedin'],
    ]);

    const columnStart = (line: string, token: string): number => {
      const idx = line.indexOf(token);
      expect(idx).toBeGreaterThanOrEqual(0);
      return displayWidth(line.slice(0, idx));
    };

    const companyCol = columnStart(lines[0] ?? '', 'COMPANY');
    expect(columnStart(lines[1] ?? '', 'Acme')).toBe(companyCol);
    expect(columnStart(lines[2] ?? '', `${family} Co`)).toBe(companyCol);
    expect(columnStart(lines[3] ?? '', 'Pra\u0301ctica')).toBe(companyCol);
    expect(columnStart(lines[4] ?? '', '🚀 Labs')).toBe(companyCol);

    const sourceCol = columnStart(lines[0] ?? '', 'SOURCE');
    expect(columnStart(lines[1] ?? '', 'getonbrd')).toBe(sourceCol);
    expect(columnStart(lines[2] ?? '', 'linkedin')).toBe(sourceCol);
    expect(columnStart(lines[3] ?? '', 'getonbrd')).toBe(sourceCol);
    expect(columnStart(lines[4] ?? '', 'linkedin')).toBe(sourceCol);
  });

  it('truncates at wide-character boundaries without splitting graphemes and keeps columns aligned', () => {
    const family = '👨\u200D👩\u200D👧';
    const lines = formatTable(
      [
        ['TITLE', 'COMPANY'],
        ['ABCD', 'AsciiCo'],
        ['日本語テスト', 'CjkCo'],
        [`${family}🚀🔥`, 'EmojiCo'],
      ],
      { maxWidths: [4] },
    );

    expect(lines).toEqual([
      'TIT…  COMPANY',
      'ABCD  AsciiCo',
      '日…   CjkCo',
      `${family}…   EmojiCo`,
    ]);

    // Every row's second column begins at display column 6 (4-col column + 2-space separator).
    expect(displayWidth((lines[0] ?? '').slice(0, (lines[0] ?? '').indexOf('COMPANY')))).toBe(6);
    expect(displayWidth((lines[1] ?? '').slice(0, (lines[1] ?? '').indexOf('AsciiCo')))).toBe(6);
    expect(displayWidth((lines[2] ?? '').slice(0, (lines[2] ?? '').indexOf('CjkCo')))).toBe(6);
    expect(displayWidth((lines[3] ?? '').slice(0, (lines[3] ?? '').indexOf('EmojiCo')))).toBe(6);
  });

  it('supports truncating the last column without adding trailing spaces', () => {
    expect(
      formatTable(
        [
          ['ID', 'NAME'],
          ['1', '日本語テスト'],
        ],
        { maxWidths: [undefined, 4] },
      ),
    ).toEqual(['ID  NAME', '1   日…']);
  });
});
