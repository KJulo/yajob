import { trimAsciiWhitespace } from '../modules/discovery/index.js';
import { displayWidth, isZeroWidthCodePoint } from './display-width.js';

/**
 * Control and Unicode line-break whitespace that must become spaces in single-line table cells:
 * HT (`\t`), LF (`\n`), VT (`\v`), FF (`\f`), CR (`\r`), NEL (`U+0085`), Line Separator
 * (`U+2028`), and Paragraph Separator (`U+2029`).
 */
const LINE_BREAK_OR_TAB = /[\t\n\v\f\r\u0085\u2028\u2029]+/g;

/**
 * Blank non-whitespace characters that render as empty cells and would bypass `\p{White_Space}`:
 * Hangul fillers (`U+3164`, `U+FFA0`), Braille Pattern Blank (`U+2800`), and standalone conjoining
 * Hangul jamo fillers (`U+115F` unless followed by `U+1161`–`U+11A7`, and `U+1160` unless preceded
 * by `U+1100`–`U+115E`).
 */
const BLANK_FILLER_CHARS =
  /[\u2800\u3164\uFFA0]|\u115F(?![\u1161-\u11A7])|(?<![\u1100-\u115E])\u1160/g;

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

const SINGLE_WHITESPACE = /^\p{White_Space}$/u;

/** Any code point outside printable non-space ASCII (`0x21`–`0x7E`). */
const NON_PRINTABLE_ASCII_URL_CHAR = /[^\u0021-\u007E]/gu;

const LONE_SURROGATE = /^\p{Cs}$/u;

/**
 * Linear-time pass over code points that collapses whitespace runs (including runs interleaved
 * with code points `displayWidth` scores as zero-width) into a single ASCII space, strips leading
 * whitespace/zero-width code points, and strips trailing whitespace (or standalone ZWJ/ZWNJ) along
 * with any zero-width code points after it while keeping combining marks/variation selectors on a
 * final visible character.
 */
function collapseWhitespaceAndTrimEdges(text: string): string {
  const out: string[] = [];
  let inWhitespace = false;
  const pendingZeroWidth: string[] = [];

  for (const char of text) {
    if (SINGLE_WHITESPACE.test(char)) {
      inWhitespace = true;
      pendingZeroWidth.length = 0;
      continue;
    }
    if (isZeroWidthCodePoint(char)) {
      if (out.length === 0) continue;
      if (inWhitespace) {
        pendingZeroWidth.push(char);
      } else {
        out.push(char);
      }
      continue;
    }
    if (inWhitespace) {
      if (out.length > 0) {
        out.push(' ');
        for (const zw of pendingZeroWidth) out.push(zw);
      }
      inWhitespace = false;
      pendingZeroWidth.length = 0;
    }
    out.push(char);
  }

  let end = out.length;
  for (let i = out.length - 1; i >= 0; i -= 1) {
    const ch = out[i];
    if (ch === undefined || !isZeroWidthCodePoint(ch)) break;
    if (ch === '\u200C' || ch === '\u200D') end = i;
  }
  if (end < out.length) out.length = end;

  return out.join('');
}

/**
 * Turns tabs, line breaks (CR/LF/VT/FF/NEL/LS/PS), and blank filler characters into spaces, strips
 * C0/C1 controls, lone surrogates (`\p{Cs}`), and Unicode format characters except ZWJ (`U+200D`)
 * and ZWNJ (`U+200C`), collapses remaining whitespace runs (including runs interleaved with
 * zero-width code points) into a single ASCII space, strips leading/trailing zero-width edge
 * sequences and whitespace, and normalizes to NFC so untrusted text cannot inject escape
 * sequences, spoof display order, or break column alignment.
 */
export function sanitizeTerminalCell(text: string): string {
  const cleaned = text
    .replace(LINE_BREAK_OR_TAB, ' ')
    .replace(BLANK_FILLER_CHARS, ' ')
    .replace(UNSAFE_TERMINAL_CHARS, '');
  return collapseWhitespaceAndTrimEdges(cleaned).normalize('NFC');
}

/**
 * Applies the same terminal safety normalization as `sanitizeTerminalCell` (line breaks/tabs,
 * blank fillers, unsafe controls/format chars, and NFC) while keeping spaces and whitespace runs
 * uncollapsed (used for columns such as profile names where exact spacing matters).
 */
function sanitizeTerminalCellPreservingWhitespace(text: string): string {
  return text
    .replace(LINE_BREAK_OR_TAB, ' ')
    .replace(BLANK_FILLER_CHARS, ' ')
    .replace(UNSAFE_TERMINAL_CHARS, '')
    .normalize('NFC');
}

/**
 * Sanitizes a URL for terminal display: trims surrounding ASCII whitespace, shows parseable
 * `http:`/`https:` URLs in normalized WHATWG form via `new URL().href` (punycode hosts, and ASCII
 * tabs/newlines dropped by the WHATWG parser) while keeping the trimmed input as fallback for
 * anything else, then UTF-8 percent-encodes every non-ASCII code point plus ASCII controls and
 * spaces (leaving printable non-space ASCII `0x21`–`0x7E`, including literal `%`, untouched) and
 * replaces lone UTF-16 surrogates with `%EF%BF%BD`. Does not NFC-normalize paths so NFD URLs remain
 * distinct from NFC URLs; the resulting pure-ASCII string is also a no-op under `formatTable`'s
 * `sanitizeTerminalCell` pass.
 */
export function sanitizeTerminalUrl(url: string): string {
  const trimmed = trimAsciiWhitespace(url);
  let normalized = trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      normalized = parsed.href;
    }
  } catch {
    // Keep the trimmed raw string when the input is not a parseable URL.
  }
  return normalized.replace(NON_PRINTABLE_ASCII_URL_CHAR, (char) =>
    LONE_SURROGATE.test(char) ? '%EF%BF%BD' : encodeURIComponent(char),
  );
}

export interface FormatTableOptions {
  /** Column indices whose cells keep their whitespace intact instead of collapsing runs. */
  readonly preserveWhitespaceColumns?: readonly number[];
}

/**
 * Formats rows as a plain-text table: every cell is sanitized via `sanitizeTerminalCell` (or
 * without collapsing whitespace for columns in `options.preserveWhitespaceColumns`), columns are
 * padded by terminal display width to their widest cell and separated by two spaces, with no
 * trailing whitespace. The first row is usually the header.
 */
export function formatTable(
  rows: readonly (readonly string[])[],
  options?: FormatTableOptions,
): string[] {
  const preserveWhitespace = new Set(options?.preserveWhitespaceColumns);
  const widths: number[] = [];
  const cells = rows.map((row) =>
    row.map((raw, column) => {
      const text = preserveWhitespace.has(column)
        ? sanitizeTerminalCellPreservingWhitespace(raw)
        : sanitizeTerminalCell(raw);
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
