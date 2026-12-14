/**
 * Control and invisible characters rejected in profile names, keywords, and locations, and escaped
 * when rendering stored profile text to a terminal:
 * - C0/DEL/C1 controls (`\p{Cc}`),
 * - Unicode format characters (`\p{Cf}`) except ZWJ (`U+200D`), ZWNJ (`U+200C`), and soft hyphen
 *   (`U+00AD`), which covers bidi controls, zero-width space, word joiners, BOM, and tag
 *   characters,
 * - Unicode line and paragraph separators (`\p{Zl}`, `\p{Zp}`),
 * - invisible code points outside `\p{Cf}`: Combining Grapheme Joiner (`U+034F`), Hangul fillers
 *   (`U+115F`, `U+1160`, `U+3164`, `U+FFA0`), Khmer inherent vowels (`U+17B4`, `U+17B5`), and the
 *   full Tags block (`U+E0000`–`U+E007F`).
 */
export const UNSAFE_TEXT_CHAR =
  /[[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]--[\u00ad\u200c\u200d]]|[\u{e0000}-\u{e007f}]|\u034f|\u115f|\u1160|\u17b4|\u17b5|\u3164|\uffa0/v;

const UNSAFE_TEXT_CHARS = new RegExp(UNSAFE_TEXT_CHAR.source, 'gv');

/** Returns whether `value` contains any character in {@link UNSAFE_TEXT_CHAR}. */
export function hasUnsafeTextChars(value: string): boolean {
  return UNSAFE_TEXT_CHAR.test(value);
}

/**
 * Rewrites control and invisible characters as `\uXXXX` (or `\u{XXXXX}` for non-BMP code points),
 * leaving printable text (including quotes and backslashes) as typed.
 */
export function escapeTerminalText(value: string): string {
  return value.replace(UNSAFE_TEXT_CHARS, (char) => {
    const code = char.codePointAt(0) ?? 0;
    return code > 0xffff ? `\\u{${code.toString(16)}}` : `\\u${code.toString(16).padStart(4, '0')}`;
  });
}
