/**
 * Terminal display-width utilities built on `Intl.Segmenter` and ES2024 Unicode properties.
 *
 * Counts grapheme clusters using terminal cell conventions:
 * - Zero-width clusters (combining marks, controls, format characters such as ZWJ/ZWNJ/soft
 *   hyphen, variation selectors, Hangul Jamo medial/trailing) have width 0.
 * - Emoji presentation sequences (RGI emoji, default emoji presentation without VS15, or
 *   extended pictographs with VS16) have width 2.
 * - East Asian Wide (`W`) and Fullwidth (`F`) characters (UAX #11) have width 2.
 * - All other clusters (including East Asian Ambiguous and Halfwidth) have width 1.
 */

const GRAPHEME_SEGMENTER = new Intl.Segmenter('en', { granularity: 'grapheme' });

// Clusters composed solely of controls, format chars (incl. ZWJ, ZWNJ, soft hyphen), combining
// marks (incl. variation selectors U+FE00-U+FE0F and U+E0100-U+E01EF), or Hangul Jamo V/T.
const ZERO_WIDTH_CLUSTER_RE = /^[\p{Cc}\p{Cf}\p{Mn}\p{Me}\u1160-\u11FF\uD7B0-\uD7FF]+$/u;
const RGI_EMOJI_RE = /^\p{RGI_Emoji}$/v;
const EMOJI_PRESENTATION_RE = /\p{Emoji_Presentation}/u;
const EXTENDED_PICTOGRAPHIC_RE = /\p{Extended_Pictographic}/u;
const REGIONAL_INDICATOR_ONLY_RE = /^[\u{1F1E6}-\u{1F1FF}]$/u;

/**
 * Sorted, inclusive `[start, end]` code point ranges for Unicode East Asian Wide (`W`) and
 * Fullwidth (`F`) characters not already covered by `Emoji_Presentation` (Unicode 16/17 UAX #11).
 * Squared CJK/kana symbols (`0x1F200..0x1F265`) are kept intact so they stay wide even with VS15.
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

/** Returns the terminal cell width (`0`, `1`, or `2`) of a single grapheme cluster. */
export function graphemeDisplayWidth(segment: string): number {
  if (segment.length === 1) {
    const code = segment.charCodeAt(0);
    if (code >= 0x20 && code <= 0x7e) return 1;
  }

  if (ZERO_WIDTH_CLUSTER_RE.test(segment)) return 0;

  if (
    RGI_EMOJI_RE.test(segment) ||
    (!segment.includes('\uFE0E') &&
      !REGIONAL_INDICATOR_ONLY_RE.test(segment) &&
      (EMOJI_PRESENTATION_RE.test(segment) ||
        (EXTENDED_PICTOGRAPHIC_RE.test(segment) && segment.includes('\uFE0F'))))
  ) {
    return 2;
  }

  for (const char of segment) {
    if (ZERO_WIDTH_CLUSTER_RE.test(char)) continue;
    const codePoint = char.codePointAt(0);
    if (codePoint !== undefined && isEastAsianWide(codePoint)) return 2;
    break;
  }

  return 1;
}

/** Returns the terminal display width (in monospace columns) of `text`. */
export function displayWidth(text: string): number {
  let width = 0;
  for (const { segment } of GRAPHEME_SEGMENTER.segment(text)) {
    width += graphemeDisplayWidth(segment);
  }
  return width;
}

/**
 * Truncates `text` to at most `maxWidth` terminal columns without splitting a grapheme cluster.
 * When `text` exceeds `maxWidth`, appends `ellipsis` (default `'…'`) if it fits within `maxWidth`.
 * The returned string's display width may be `maxWidth - 1` when the next cluster has width 2.
 */
export function truncateToDisplayWidth(text: string, maxWidth: number, ellipsis = '…'): string {
  if (maxWidth === Number.POSITIVE_INFINITY) return text;
  const limit = Math.max(0, Math.floor(Number.isNaN(maxWidth) ? 0 : maxWidth));
  if (limit === 0) return '';
  if (displayWidth(text) <= limit) return text;

  const ellipsisWidth = displayWidth(ellipsis);
  const useEllipsis = ellipsisWidth <= limit;
  const budget = useEllipsis ? limit - ellipsisWidth : limit;

  let used = 0;
  let result = '';
  for (const { segment } of GRAPHEME_SEGMENTER.segment(text)) {
    const width = graphemeDisplayWidth(segment);
    if (used + width > budget || (width === 0 && used === budget)) break;
    result += segment;
    used += width;
  }
  return useEllipsis ? `${result}${ellipsis}` : result;
}
