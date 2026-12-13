import { describe, expect, it } from 'vitest';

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

  it('aligns CJK, emoji, Hindi, Persian ZWNJ and combining-mark rows with ASCII rows', () => {
    const family = '👨\u200D👩\u200D👧';
    expect(
      formatTable([
        ['TITLE', 'COMPANY', 'SOURCE'],
        ['Senior Dev', 'Acme', 'getonbrd'],
        ['中文開発', `${family} Co`, 'linkedin'],
        ['می\u200Cخواهم', 'Pra\u0301ctica', 'getonbrd'],
        ['हिन्दी', '🚀 Labs', 'linkedin'],
      ]),
    ).toEqual([
      'TITLE       COMPANY   SOURCE',
      'Senior Dev  Acme      getonbrd',
      `中文開発    ${family} Co     linkedin`,
      'می\u200Cخواهم     Pra\u0301ctica  getonbrd',
      'हिन्दी       🚀 Labs   linkedin',
    ]);
  });
});
