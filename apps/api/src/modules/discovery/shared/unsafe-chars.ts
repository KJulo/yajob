/**
 * Control and invisible characters rejected in new profile names, keywords, and locations, and
 * escaped when rendering stored profile text to a terminal:
 * - C0/DEL/C1 controls (`\p{Cc}`),
 * - Unicode format characters (`\p{Cf}`) except ZWJ (`U+200D`) and ZWNJ (`U+200C`), which covers
 *   bidi controls, soft hyphen (`U+00AD`), zero-width space, word joiners, BOM, tag characters,
 *   and visible Arabic `\p{Cf}` marks (`U+0600`–`U+0605`, `U+06DD`),
 * - Unicode line and paragraph separators (`\p{Zl}`, `\p{Zp}`),
 * - invisible code points outside `\p{Cf}`: Combining Grapheme Joiner (`U+034F`), Hangul fillers
 *   (`U+115F`, `U+1160`, `U+3164`, `U+FFA0`), Khmer inherent vowels (`U+17B4`, `U+17B5`), and the
 *   full Tags block (`U+E0000`–`U+E007F`).
 *
 * Intentionally also rejects subdivision flag emoji (e.g. England, Scotland, Wales, which use the
 * Tags block) and visible Arabic `\p{Cf}` marks (`U+0600`–`U+0605`, `U+06DD`).
 */
export const UNSAFE_TEXT_CHAR =
  /[[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]--[\u200c\u200d]]|[\u{e0000}-\u{e007f}]|\u034f|\u115f|\u1160|\u17b4|\u17b5|\u3164|\uffa0/v;

const UNSAFE_TEXT_CHARS = new RegExp(UNSAFE_TEXT_CHAR.source, 'gv');
/** C0 (U+0000–U+001F), DEL (U+007F) and C1 (U+0080–U+009F) control characters. */
const CONTROL_CHAR = /\p{Cc}/u;
const SURROUNDING_ASCII_WHITESPACE = /^[ \t\r\n]+|[ \t\r\n]+$/g;

/** Returns whether `value` contains any character in {@link UNSAFE_TEXT_CHAR}. */
export function hasUnsafeTextChars(value: string): boolean {
  return UNSAFE_TEXT_CHAR.test(value);
}

/** Returns whether `value` contains any C0, DEL, or C1 control character (`\p{Cc}`). */
export function hasControlChars(value: string): boolean {
  return CONTROL_CHAR.test(value);
}

/**
 * Trims surrounding ASCII whitespace (` `, `\t`, `\r`, `\n`) without stripping Unicode format or
 * line/paragraph separator characters (`U+FEFF`, `U+2028`, `U+2029`) that `String.prototype.trim()`
 * removes silently.
 */
export function trimAsciiWhitespace(value: string): string {
  return value.replace(SURROUNDING_ASCII_WHITESPACE, '');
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
