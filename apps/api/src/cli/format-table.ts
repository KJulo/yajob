import { displayWidth, ZERO_WIDTH_CODE_POINT_CLASS } from './display-width.js';

/**
 * Control and Unicode line-break whitespace that must become spaces in single-line table cells:
 * HT (`\t`), LF (`\n`), VT (`\v`), FF (`\f`), CR (`\r`), NEL (`U+0085`), Line Separator
 * (`U+2028`), and Paragraph Separator (`U+2029`).
 */
const LINE_BREAK_OR_TAB = /[\t\n\v\f\r\u0085\u2028\u2029]+/g;

/**
 * Blank non-whitespace characters that render as empty cells and would bypass `\p{White_Space}`:
 * Hangul fillers (`U+115F`, `U+1160`, `U+3164`, `U+FFA0`) and Braille Pattern Blank (`U+2800`).
 */
const BLANK_FILLER_CHARS = /[\u115F\u1160\u2800\u3164\uFFA0]/g;

/**
 * C0/C1 control characters (`\p{Cc}`), lone UTF-16 surrogates (`\p{Cs}`), and all Unicode format
 * characters (`\p{Cf}`) except ZWJ (`U+200D`) and ZWNJ (`U+200C`). This strips escape/control
 * bytes, unpaired surrogates, all bidi controls (`U+061C`, `U+200E–U+200F`, `U+202A–U+202E`,
 * `U+2066–U+2069`), soft hyphen (`U+00AD`, which terminals draw as a visible hyphen in
 * non-wrapping cells), tag characters and other invisible format controls, while keeping ZWJ/ZWNJ
 * and variation selectors (`\p{Mn}`) needed by emoji sequences and scripts such as Persian and
 * Hindi.
 */
const UNSAFE_TERMINAL_CHARS = /[[\p{Cc}\p{Cf}\p{Cs}]--[\u200C\u200D]]/gv;

/**
 * Any run of Unicode whitespace—including runs interleaved with code points that `displayWidth`
 * scores as zero columns wide (such as ZWJ/ZWNJ, `U+034F`, or variation selectors)—that could
 * otherwise render as two or more spaces and look like a column break.
 */
const WHITESPACE_RUN = new RegExp(
  String.raw`\p{White_Space}+(?:[${ZERO_WIDTH_CODE_POINT_CLASS}]+\p{White_Space}+)*`,
  'gu',
);

/** Leading whitespace and zero-width code points at the start of a cell (no base character). */
const LEADING_SPACE_OR_ZERO_WIDTH = new RegExp(
  String.raw`^[\p{White_Space}${ZERO_WIDTH_CODE_POINT_CLASS}]+`,
  'u',
);

/**
 * Trailing whitespace (or standalone ZWJ/ZWNJ) together with any zero-width code points after it
 * at the end of a cell, while preserving combining marks and variation selectors attached to a
 * final visible character (such as `x\u0301` or `❤\uFE0F`).
 */
const TRAILING_SPACE_OR_ZERO_WIDTH = new RegExp(
  String.raw`(?:\p{White_Space}|[\u200C\u200D])[\p{White_Space}${ZERO_WIDTH_CODE_POINT_CLASS}]*$`,
  'u',
);

/** Any code point outside printable non-space ASCII (`0x21`–`0x7E`). */
const NON_PRINTABLE_ASCII_URL_CHAR = /[^\u0021-\u007E]/gu;

const LONE_SURROGATE = /^\p{Cs}$/u;

/**
 * Turns tabs, line breaks (CR/LF/VT/FF/NEL/LS/PS), and blank filler characters into spaces, strips
 * C0/C1 controls, lone surrogates (`\p{Cs}`), and Unicode format characters except ZWJ (`U+200D`)
 * and ZWNJ (`U+200C`), collapses remaining whitespace runs (including runs interleaved with
 * zero-width code points) into a single ASCII space, strips leading/trailing zero-width edge
 * sequences and whitespace, and normalizes to NFC so untrusted text cannot inject escape
 * sequences, spoof display order, or break column alignment.
 */
export function sanitizeTerminalCell(text: string): string {
  return text
    .replace(LINE_BREAK_OR_TAB, ' ')
    .replace(BLANK_FILLER_CHARS, ' ')
    .replace(UNSAFE_TERMINAL_CHARS, '')
    .replace(WHITESPACE_RUN, ' ')
    .replace(LEADING_SPACE_OR_ZERO_WIDTH, '')
    .replace(TRAILING_SPACE_OR_ZERO_WIDTH, '')
    .normalize('NFC')
    .trim();
}

/**
 * Sanitizes a URL for terminal display by UTF-8 percent-encoding every non-ASCII code point plus
 * ASCII controls and spaces (leaving printable non-space ASCII `0x21`–`0x7E`, including literal `%`,
 * untouched) and replacing lone UTF-16 surrogates with `%EF%BF%BD`. Does not NFC-normalize so NFD
 * URLs remain distinct from NFC URLs; the resulting pure-ASCII string is also a no-op under
 * `formatTable`'s `sanitizeTerminalCell` pass.
 */
export function sanitizeTerminalUrl(url: string): string {
  return url.replace(NON_PRINTABLE_ASCII_URL_CHAR, (char) =>
    LONE_SURROGATE.test(char) ? '%EF%BF%BD' : encodeURIComponent(char),
  );
}

/**
 * Formats rows as a plain-text table: every cell is sanitized via `sanitizeTerminalCell`, columns
 * are padded by terminal display width to their widest cell and separated by two spaces, with no
 * trailing whitespace. The first row is usually the header.
 */
export function formatTable(rows: readonly (readonly string[])[]): string[] {
  const widths: number[] = [];
  const cells = rows.map((row) =>
    row.map((raw, column) => {
      const text = sanitizeTerminalCell(raw);
      const width = displayWidth(text);
      widths[column] = Math.max(widths[column] ?? 0, width);
      return { text, width };
    }),
  );

  return cells.map((row) =>
    row
      .map(({ text, width }, column) => {
        if (column === row.length - 1) return text;
        const padding = Math.max(0, (widths[column] ?? 0) - width);
        return padding > 0 ? `${text}${' '.repeat(padding)}` : text;
      })
      .join('  ')
      .trimEnd(),
  );
}
