import { describe, expect, it } from 'vitest';

import { sanitizeTerminalCell } from './list.command.js';

describe('sanitizeTerminalCell', () => {
  it('keeps family emoji ZWJ sequences, variation selectors and soft hyphens intact', () => {
    const family = '👨\u200D👩\u200D👧';
    expect(sanitizeTerminalCell(`${family} Family Co`)).toBe(`${family} Family Co`);
    expect(sanitizeTerminalCell('I ❤\uFE0F TS')).toBe('I ❤\uFE0F TS');
    expect(sanitizeTerminalCell('soft\u00ADhyphen')).toBe('soft\u00ADhyphen');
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

  it('strips bidi embeddings, overrides, isolates and directional marks', () => {
    const allBidi = '\u061C\u200E\u200F\u202A\u202B\u202C\u202D\u202E\u2066\u2067\u2068\u2069';
    expect(sanitizeTerminalCell(`Safe${allBidi}Text`)).toBe('SafeText');
  });

  it('strips invisible spoofing format characters (ZWSP, word joiner, BOM, deprecated controls)', () => {
    expect(sanitizeTerminalCell('\uFEFFFoo\u200BBar\u2060Baz\u206A\u206F')).toBe('FooBarBaz');
  });

  it('normalizes NFD accents to NFC and trims surrounding whitespace', () => {
    expect(sanitizeTerminalCell('  Pra\u0301ctica  ')).toBe('Práctica');
  });
});
