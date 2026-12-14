import { displayWidth } from './display-width.js';

/**
 * Control and Unicode line-break whitespace that must become spaces in single-line table cells:
 * HT (`\t`), LF (`\n`), VT (`\v`), FF (`\f`), CR (`\r`), NEL (`U+0085`), Line Separator
 * (`U+2028`), and Paragraph Separator (`U+2029`).
 */
const LINE_BREAK_OR_TAB = /[\t\n\v\f\r\u0085\u2028\u2029]+/g;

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

/** Any run of Unicode whitespace that could otherwise look like a two-space column break. */
const WHITESPACE_RUN = /\p{White_Space}+/gu;

const JOINER_CHARS = /[\u200C\u200D]/g;

/**
 * Turns tabs and line breaks (CR/LF/VT/FF/NEL/LS/PS) into spaces, strips C0/C1 controls, lone
 * surrogates (`\p{Cs}`), and Unicode format characters except ZWJ (`U+200D`) and ZWNJ (`U+200C`),
 * collapses remaining whitespace runs into a single ASCII space so a cell cannot mimic a two-space
 * column break, and normalizes to NFC so untrusted text cannot inject escape sequences, spoof
 * display order, or break column alignment.
 */
export function sanitizeTerminalCell(text: string): string {
  return text
    .replace(LINE_BREAK_OR_TAB, ' ')
    .replace(UNSAFE_TERMINAL_CHARS, '')
    .replace(WHITESPACE_RUN, ' ')
    .normalize('NFC')
    .trim();
}

/**
 * Sanitizes a URL for terminal display, percent-encoding ZWJ (`U+200D` → `%E2%80%8D`) and ZWNJ
 * (`U+200C` → `%E2%80%8C`) so hidden joiners become visible without altering the stored URL target.
 */
export function sanitizeTerminalUrl(url: string): string {
  return sanitizeTerminalCell(url).replace(JOINER_CHARS, (char) => encodeURIComponent(char));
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
