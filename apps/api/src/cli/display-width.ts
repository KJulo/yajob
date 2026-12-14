/**
 * Terminal display-width helper built on `Intl.Segmenter` and ES2024 Unicode properties.
 *
 * Counts each grapheme cluster as the sum of its code points' `wcwidth` values (`0` for
 * controls, format characters such as ZWJ/ZWNJ, nonspacing/enclosing combining marks including
 * variation selectors, and Hangul Jamo medial/trailing; `2` for East Asian Wide/Fullwidth; `1`
 * otherwise), except emoji clusters (`\p{RGI_Emoji}`, or starting with `\p{Emoji_Presentation}`
 * other than a lone regional indicator), which count as `2`.
 */

const GRAPHEME_SEGMENTER = new Intl.Segmenter('en', { granularity: 'grapheme' });

/** Character class body matching code points that `displayWidth` scores as zero columns wide. */
export const ZERO_WIDTH_CODE_POINT_CLASS = String.raw`\p{Cc}\p{Cf}\p{Mn}\p{Me}\u1160-\u11FF\uD7B0-\uD7FF`;

const ZERO_WIDTH_CODE_POINT_RE = new RegExp(`^[${ZERO_WIDTH_CODE_POINT_CLASS}]$`, 'u');
const RGI_EMOJI_RE = /^\p{RGI_Emoji}$/v;
const EMOJI_PRESENTATION_START_RE = /^\p{Emoji_Presentation}/u;
const REGIONAL_INDICATOR_RE = /^[\u{1F1E6}-\u{1F1FF}]$/u;

/**
 * Sorted, inclusive `[start, end]` code point ranges for Unicode East Asian Wide (`W`) and
 * Fullwidth (`F`) characters not already covered by `Emoji_Presentation` (Unicode 16/17 UAX #11).
 */
const EAST_ASIAN_WIDE_RANGES: readonly (readonly [number, number])[] = [
  [0x1100, 0x115f], // Hangul Jamo Choseong
  [0x2329, 0x232a], // Left/Right-pointing angle brackets
  [0x2630, 0x2637], // Trigrams
  [0x268a, 0x268f], // Monograms & digrams
  [0x2e80, 0x2e99], // CJK Radicals Supplement
  [0x2e9b, 0x2ef3], // CJK Radicals Supplement
  [0x2f00, 0x2fd5], // Kangxi Radicals
  [0x2ff0, 0x303e], // Ideographic Description, CJK Symbols & Punctuation (incl. U+3000)
  [0x3041, 0x3096], // Hiragana
  [0x3099, 0x30ff], // Katakana & kana marks (U+3099/U+309A combining marks filtered above)
  [0x3105, 0x312f], // Bopomofo
  [0x3131, 0x318e], // Hangul Compatibility Jamo
  [0x3190, 0x31e5], // Kanbun, Bopomofo Extended, CJK Strokes
  [0x31ef, 0x321e], // Katakana Phonetic Extensions, Enclosed CJK
  [0x3220, 0x3247], // Enclosed CJK Letters and Months
  [0x3250, 0xa48c], // Enclosed CJK, CJK Unified Ideographs (Ext A + BMP), Yi Syllables
  [0xa490, 0xa4c6], // Yi Radicals
  [0xa960, 0xa97c], // Hangul Jamo Extended-A
  [0xac00, 0xd7a3], // Hangul Syllables
  [0xf900, 0xfaff], // CJK Compatibility Ideographs
  [0xfe10, 0xfe19], // Vertical Forms
  [0xfe30, 0xfe52], // CJK Compatibility Forms & Small Form Variants
  [0xfe54, 0xfe66], // Small Form Variants
  [0xfe68, 0xfe6b], // Small Form Variants
  [0xff01, 0xff60], // Fullwidth ASCII variants
  [0xffe0, 0xffe6], // Fullwidth symbol variants
  [0x16fe0, 0x16fe4], // Ideographic Symbols and Punctuation
  [0x16ff0, 0x16ff1], // Ideographic Symbols and Punctuation
  [0x17000, 0x187f7], // Tangut
  [0x18800, 0x18cd5], // Tangut Components & Supplement
  [0x18cff, 0x18d08], // Khitan Small Script & Tangut Supplement
  [0x1aff0, 0x1aff3], // Kana Extended-B
  [0x1aff5, 0x1affb], // Kana Extended-B
  [0x1affd, 0x1affe], // Kana Extended-B
  [0x1b000, 0x1b122], // Kana Supplement & Kana Extended-A
  [0x1b132, 0x1b132], // Small Kana Extension
  [0x1b150, 0x1b152], // Small Kana Extension
  [0x1b155, 0x1b155], // Small Kana Extension
  [0x1b164, 0x1b167], // Small Kana Extension
  [0x1b170, 0x1b2fb], // Nushu
  [0x1d300, 0x1d356], // Tai Xuan Jing Symbols
  [0x1d360, 0x1d376], // Counting Rod Numerals
  [0x1f200, 0x1f202], // Enclosed Ideographic Supplement (Kana)
  [0x1f210, 0x1f23b], // Enclosed Ideographic Supplement (CJK)
  [0x1f240, 0x1f248], // Tortoise Shell Bracketed CJK
  [0x1f250, 0x1f251], // Circled Ideographs
  [0x1f260, 0x1f265], // Rounded Symbols
  [0x20000, 0x2fffd], // SIP (CJK Unified Ideographs Extensions B-F & reserved default-wide)
  [0x30000, 0x3fffd], // TIP (CJK Unified Ideographs Extensions G-I & reserved default-wide)
];

function isEastAsianWide(codePoint: number): boolean {
  if (codePoint < 0x1100) return false;
  let low = 0;
  let high = EAST_ASIAN_WIDE_RANGES.length - 1;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    const range = EAST_ASIAN_WIDE_RANGES[mid];
    if (range === undefined) return false;
    if (codePoint < range[0]) {
      high = mid - 1;
    } else if (codePoint > range[1]) {
      low = mid + 1;
    } else {
      return true;
    }
  }
  return false;
}

function codePointDisplayWidth(char: string): number {
  const codePoint = char.codePointAt(0);
  if (codePoint === undefined) return 0;
  if (codePoint >= 0x20 && codePoint <= 0x7e) return 1;
  if (ZERO_WIDTH_CODE_POINT_RE.test(char)) return 0;
  if (
    isEastAsianWide(codePoint) ||
    (EMOJI_PRESENTATION_START_RE.test(char) && !REGIONAL_INDICATOR_RE.test(char))
  ) {
    return 2;
  }
  return 1;
}

/** Returns the terminal cell width of a single grapheme cluster. */
export function graphemeDisplayWidth(segment: string): number {
  if (segment.length === 1) {
    const code = segment.charCodeAt(0);
    if (code >= 0x20 && code <= 0x7e) return 1;
  }

  if (
    RGI_EMOJI_RE.test(segment) ||
    (EMOJI_PRESENTATION_START_RE.test(segment) && !REGIONAL_INDICATOR_RE.test(segment))
  ) {
    return 2;
  }

  let width = 0;
  for (const char of segment) {
    width += codePointDisplayWidth(char);
  }
  return width;
}

/** Returns the terminal display width (in monospace columns) of `text`. */
export function displayWidth(text: string): number {
  let width = 0;
  for (const { segment } of GRAPHEME_SEGMENTER.segment(text)) {
    width += graphemeDisplayWidth(segment);
  }
  return width;
}
