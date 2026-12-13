import { describe, expect, it } from 'vitest';

import { sanitizeTerminalCell } from './list.command.js';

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
