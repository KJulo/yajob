import { describe, expect, it } from 'vitest';

import { displayWidth, truncateToDisplayWidth } from './display-width.js';

describe('displayWidth', () => {
  it('measures ASCII and Latin strings including NFD combining marks', () => {
    expect(displayWidth('')).toBe(0);
    expect(displayWidth('hello')).toBe(5);
    expect(displayWidth('Práctica')).toBe(8);
    expect(displayWidth('Pra\u0301ctica')).toBe(8);
  });

  it('counts East Asian Wide and Fullwidth characters as width 2 and Halfwidth as width 1', () => {
    expect(displayWidth('漢字')).toBe(4);
    expect(displayWidth('日本語')).toBe(6);
    expect(displayWidth('한국어')).toBe(6);
    expect(displayWidth('ＡＢ')).toBe(4);
    expect(displayWidth('アイ')).toBe(4);
    expect(displayWidth('ｱｲ')).toBe(2);
    expect(displayWidth('　')).toBe(2);
    expect(displayWidth('か\u3099')).toBe(2);
  });

  it('counts emoji presentation and ZWJ emoji sequences as width 2 and text presentation as width 1', () => {
    expect(displayWidth('😀')).toBe(2);
    expect(displayWidth('👨\u200D👩\u200D👧')).toBe(2);
    expect(displayWidth('👨\u200D👩\u200D👧\u200D👦')).toBe(2);
    expect(displayWidth('👩\u200D💻')).toBe(2);
    expect(displayWidth('👍🏽')).toBe(2);
    expect(displayWidth('❤\uFE0F')).toBe(2);
    expect(displayWidth('❤')).toBe(1);
    expect(displayWidth('❤\uFE0E')).toBe(1);
    expect(displayWidth('1\uFE0F\u20E3')).toBe(2);
    expect(displayWidth('🇺🇸')).toBe(2);
    expect(displayWidth('🇦')).toBe(1);
    expect(displayWidth('🏴󠁧󠁢󠁥󠁮󠁧󠁿')).toBe(2);
  });

  it('counts zero-width characters (combining marks, ZWJ, ZWNJ, soft hyphen, variation selectors) as 0', () => {
    expect(displayWidth('\u0301')).toBe(0);
    expect(displayWidth('\u200D')).toBe(0);
    expect(displayWidth('\u200C')).toBe(0);
    expect(displayWidth('\u00AD')).toBe(0);
    expect(displayWidth('\uFE0F')).toBe(0);
    expect(displayWidth('soft\u00ADhyphen')).toBe(10);
    // Persian "می‌خواهم" (7 base letters + 1 ZWNJ = width 7).
    expect(displayWidth('می\u200Cخواهم')).toBe(7);
  });
});

describe('truncateToDisplayWidth', () => {
  it('returns the original string when it already fits', () => {
    expect(truncateToDisplayWidth('日本語', 6)).toBe('日本語');
    expect(truncateToDisplayWidth('👨\u200D👩\u200D👧', 2)).toBe('👨\u200D👩\u200D👧');
    expect(truncateToDisplayWidth('abc', Number.POSITIVE_INFINITY)).toBe('abc');
  });

  it('truncates at wide-character boundaries without splitting CJK or emoji grapheme clusters', () => {
    // Budget for prefix is 4 - 1 = 3: '日' (2) fits, '本' (+2 = 4) does not -> '日…' (width 3).
    expect(truncateToDisplayWidth('日本語テスト', 4)).toBe('日…');
    expect(displayWidth(truncateToDisplayWidth('日本語テスト', 4))).toBe(3);

    // Budget is 3 - 1 = 2: '日' (2) fits exactly -> '日…' (width 3).
    expect(truncateToDisplayWidth('日本語', 3)).toBe('日…');
    expect(displayWidth(truncateToDisplayWidth('日本語', 3))).toBe(3);

    // Without ellipsis: '日' (2) fits, '本' (+2 = 4 > 3) does not -> '日' (width 2).
    expect(truncateToDisplayWidth('日本語', 3, '')).toBe('日');

    // Family emoji (width 2) after 'a' (width 1): budget 2 cannot fit the emoji without splitting.
    const family = '👨\u200D👩\u200D👧';
    expect(truncateToDisplayWidth(`a${family}b`, 3)).toBe('a…');
    expect(truncateToDisplayWidth(`${family}a`, 2)).toBe('…');
    expect(truncateToDisplayWidth(`${family}🚀🔥`, 4)).toBe(`${family}…`);
  });

  it('never splits combining marks from their base character', () => {
    expect(truncateToDisplayWidth('a\u0301bc', 2)).toBe('a\u0301…');
    expect(truncateToDisplayWidth('a\u00ADbc', 2)).toBe('a…');
  });

  it('handles zero, negative, NaN and smaller-than-ellipsis limits safely', () => {
    expect(truncateToDisplayWidth('abc', 0)).toBe('');
    expect(truncateToDisplayWidth('abc', -5)).toBe('');
    expect(truncateToDisplayWidth('abc', Number.NaN)).toBe('');
    expect(truncateToDisplayWidth('abc', 1, '...')).toBe('a');
  });
});
