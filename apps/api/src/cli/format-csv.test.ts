import { describe, expect, it } from 'vitest';

import { formatCsv, formatCsvCell, UTF8_BOM } from './format-csv.js';

describe('formatCsvCell', () => {
  it('formats null and undefined as empty string and keeps numeric values unguarded', () => {
    expect(formatCsvCell(null)).toBe('');
    expect(formatCsvCell(undefined)).toBe('');
    expect(formatCsvCell(4500)).toBe('4500');
    expect(formatCsvCell(-250)).toBe('-250');
    expect(formatCsvCell('plain')).toBe('plain');
  });

  it('quotes cells containing commas, double quotes, CR or LF and doubles inner quotes', () => {
    expect(formatCsvCell('Santiago, Chile')).toBe('"Santiago, Chile"');
    expect(formatCsvCell('Role "Lead"')).toBe('"Role ""Lead"""');
    expect(formatCsvCell('line1\nline2')).toBe('"line1\nline2"');
    expect(formatCsvCell('line1\r\nline2')).toBe('"line1\r\nline2"');
  });

  it.each([
    ['=SUM(A1:A2)', "'=SUM(A1:A2)"],
    ['+1+1', "'+1+1"],
    ['-10', "'-10"],
    ['@SUM(1,2)', `"'@SUM(1,2)"`],
    ['\tcmd', "'\tcmd"],
    ['\rcmd', `"'` + '\rcmd"'],
    [' =HYPERLINK("http://evil")', `"' =HYPERLINK(""http://evil"")"`],
    ['\u00a0+1', "'\u00a0+1"],
    ['   -1+1', "'   -1+1"],
    ['\n@SUM(A1)', `"'` + '\n@SUM(A1)"'],
  ])('guards string cells against formula injection for %j', (input, expected) => {
    expect(formatCsvCell(input)).toBe(expected);
  });

  it('does not guard benign strings with leading whitespace', () => {
    expect(formatCsvCell('  Senior Engineer')).toBe('  Senior Engineer');
    expect(formatCsvCell('\u00a0Santiago')).toBe('\u00a0Santiago');
  });

  it('preserves accented Spanish text without escaping', () => {
    expect(formatCsvCell('Práctica Ingeniería')).toBe('Práctica Ingeniería');
    expect(formatCsvCell('Ñuñoa, Región Metropolitana')).toBe('"Ñuñoa, Región Metropolitana"');
  });
});

describe('formatCsv', () => {
  it('starts with UTF-8 BOM bytes (EF BB BF) and uses CRLF line endings', () => {
    const csv = formatCsv(
      ['title', 'location', 'salary'],
      [
        ['Práctica Frontend', 'Ñuñoa, Chile', 1200],
        ['=HYPERLINK("http://evil")', null, undefined],
      ],
    );

    expect(csv.startsWith(UTF8_BOM)).toBe(true);
    const bytes = Buffer.from(csv, 'utf8');
    expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(csv).toBe(
      `${UTF8_BOM}title,location,salary\r\n` +
        `Práctica Frontend,"Ñuñoa, Chile",1200\r\n` +
        `"'=HYPERLINK(""http://evil"")",,\r\n`,
    );
  });

  it('renders header only with BOM and trailing CRLF when rows are empty', () => {
    expect(formatCsv(['id', 'title'], [])).toBe(`${UTF8_BOM}id,title\r\n`);
  });
});
