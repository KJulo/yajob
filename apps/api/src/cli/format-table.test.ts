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
});
