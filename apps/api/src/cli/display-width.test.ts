import { describe, expect, it } from 'vitest';

import { displayWidth } from './display-width.js';

describe('displayWidth', () => {
  it('measures ASCII and Latin strings including NFD combining marks', () => {
    expect(displayWidth('')).toBe(0);
    expect(displayWidth('hello')).toBe(5);
    expect(displayWidth('Práctica')).toBe(8);
    expect(displayWidth('Pra\u0301ctica')).toBe(8);
  });

  it('counts East Asian Wide and Fullwidth characters as width 2 and Halfwidth as width 1', () => {
    expect(displayWidth('中文')).toBe(4);
    expect(displayWidth('日本語')).toBe(6);
    expect(displayWidth('한국어')).toBe(6);
    expect(displayWidth('ＡＢ')).toBe(4);
    expect(displayWidth('アイ')).toBe(4);
    expect(displayWidth('ｱｲ')).toBe(2);
    expect(displayWidth('　')).toBe(2);
    expect(displayWidth('か\u3099')).toBe(2);
  });

  it('counts spacing code points inside multi-codepoint Indic, Thai and Persian clusters per wcwidth', () => {
    expect(displayWidth('हिन्दी')).toBe(5);
    expect(displayWidth('का')).toBe(2);
    expect(displayWidth('กำ')).toBe(2);
    expect(displayWidth('क\u094D\u200Dष')).toBe(2);
    expect(displayWidth('क\u094D\u200Cष')).toBe(2);
    expect(displayWidth('می\u200Cخواهم')).toBe(7);
  });

  it('counts emoji clusters as width 2 and checks Emoji_Presentation only on the first code point', () => {
    expect(displayWidth('😀')).toBe(2);
    expect(displayWidth('👨\u200D👩\u200D👧')).toBe(2);
    expect(displayWidth('👨\u200D👩\u200D👧\u200D👦')).toBe(2);
    expect(displayWidth('👩\u200D💻')).toBe(2);
    expect(displayWidth('👍🏽')).toBe(2);
    expect(displayWidth('❤\uFE0F')).toBe(2);
    expect(displayWidth('❤')).toBe(1);
    expect(displayWidth('❤\uFE0E')).toBe(1);
    // VS15 does not shrink default Emoji_Presentation characters (matches wcwidth).
    expect(displayWidth('⚡\uFE0E')).toBe(2);
    expect(displayWidth('1\uFE0F\u20E3')).toBe(2);
    expect(displayWidth('🇺🇸')).toBe(2);
    expect(displayWidth('🇦')).toBe(1);
    expect(displayWidth('🏴󠁧󠁢󠁥󠁮󠁧󠁿')).toBe(2);
    // Non-emoji base followed by a stray skin-tone modifier sums per code point (1 + 2 = 3).
    expect(displayWidth('a🏻')).toBe(3);
  });

  it('counts zero-width combining marks, ZWJ, ZWNJ and variation selectors as 0', () => {
    expect(displayWidth('\u0301')).toBe(0);
    expect(displayWidth('\u200D')).toBe(0);
    expect(displayWidth('\u200C')).toBe(0);
    expect(displayWidth('\uFE0F')).toBe(0);
    expect(displayWidth('\uFE0E')).toBe(0);
  });
});
