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
 * Hangul jamo fillers (`U+115F` unless followed by a jungseong in `U+1161`–`U+11A7` or Hangul Jamo
 * Extended-B `U+D7B0`–`U+D7C6`, and `U+1160` unless preceded by a choseong in `U+1100`–`U+115E` or
 * Hangul Jamo Extended-A `U+A960`–`U+A97C`).
 */
const BLANK_FILLER_CHARS =
  /[\u2800\u3164\uFFA0]|\u115F(?![\u1161-\u11A7\uD7B0-\uD7C6])|(?<![\u1100-\u115E\uA960-\uA97C])\u1160/g;

/**
 * What the profile name column escapes: every `\p{White_Space}` code point other than U+0020 and
 * every `BLANK_FILLER_CHARS` match, together with the run of non-whitespace zero-width or unsafe
 * code points right after it (so a combining mark or variation selector cannot attach to the last
 * hex digit of the escape).
 */
const PROFILE_NAME_ESCAPED_RUN = new RegExp(
  String.raw`(?:[\p{White_Space}--[\u0020]]|${BLANK_FILLER_CHARS.source})[[\p{Cc}\p{Cf}\p{Cs}\p{Mn}\p{Me}\u1160-\u11FF\uD7B0-\uD7FF]--\p{White_Space}]*`,
  'gv',
);

/** One code point that `UNSAFE_TERMINAL_CHARS` strips. */
const SINGLE_UNSAFE_TERMINAL_CHAR = /^[[\p{Cc}\p{Cf}\p{Cs}]--[\u200C\u200D]]$/v;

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

  out.length = trailingZeroWidthEdgeStart(out);
  return out.join('');
}

/**
 * Returns the length `chars` keeps once a trailing standalone ZWJ/ZWNJ and any zero-width code
 * points after it are dropped; combining marks/variation selectors on a final visible character
 * (with no ZWJ/ZWNJ after it) are kept.
 */
function trailingZeroWidthEdgeStart(chars: readonly string[]): number {
  let end = chars.length;
  for (let i = chars.length - 1; i >= 0; i -= 1) {
    const ch = chars[i];
    if (ch === undefined || !isZeroWidthCodePoint(ch)) break;
    if (ch === '\u200C' || ch === '\u200D') end = i;
  }
  return end;
}

/**
 * Escapes one code point in `escapeTerminalText`'s format (`\uxxxx` in lowercase hex for BMP code
 * points, `\u{xxxxx}` above the BMP) so the list column matches `profile show`/`remove`.
 */
function escapeProfileNameChar(char: string): string {
  const code = char.codePointAt(0) ?? 0;
  return code > 0xffff ? `\\u{${code.toString(16)}}` : `\\u${code.toString(16).padStart(4, '0')}`;
}

/**
 * Escapes a `PROFILE_NAME_ESCAPED_RUN` match: the blank and the zero-width code points after it are
 * escaped, and unsafe code points in that run are dropped as `UNSAFE_TERMINAL_CHARS` would.
 */
function escapeProfileNameRun(run: string): string {
  let out = '';
  let first = true;
  for (const char of run) {
    if (first || !SINGLE_UNSAFE_TERMINAL_CHAR.test(char)) out += escapeProfileNameChar(char);
    first = false;
  }
  return out;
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
 * Sanitizes columns such as profile names where exact spacing matters, so names that differ only
 * in their blanks print differently: every `\p{White_Space}` code point other than U+0020 (tabs and
 * line breaks included) and every blank filler is escaped in `escapeTerminalText`'s format
 * (`\u00a0`, `\u2800`, `\u{xxxxx}`), as are zero-width code points right after such a blank (so
 * `x` + NBSP + U+FE0F prints `x\u00a0\ufe0f`, not a variation selector on the hex digit), then unsafe controls/format characters are stripped as in
 * `sanitizeTerminalCell`, the text is normalized to NFC, and leading zero-width code points plus a
 * trailing standalone ZWJ/ZWNJ and any zero-width code points after it are escaped the same way
 * rather than dropped, so `Acme`, `Acme` + ZWJ and a leading combining mark + `Acme` print
 * differently (combining marks/variation selectors on a final visible character are kept as they
 * are). Nothing is trimmed, U+0020 is never collapsed, and the output is printable text that
 * `displayWidth` measures correctly. Backslashes are not escaped, so escapes already applied
 * upstream by `escapeTerminalText` pass through unchanged; a literally typed `\u00a0` therefore
 * looks the same as an escaped one (as in `profile show`/`remove`). In `profile list`, U+115F and
 * U+1160 already arrive escaped by `escapeTerminalText`, so the Hangul extended-jamo exception in
 * `BLANK_FILLER_CHARS` only matters for normal columns.
 */
function sanitizeTerminalCellPreservingWhitespace(text: string): string {
  const normalized = text
    .replace(PROFILE_NAME_ESCAPED_RUN, escapeProfileNameRun)
    .replace(UNSAFE_TERMINAL_CHARS, '')
    .normalize('NFC');
  const chars = Array.from(normalized);
  let start = 0;
  while (start < chars.length && isZeroWidthCodePoint(chars[start] ?? '')) start += 1;
  const end = Math.max(start, trailingZeroWidthEdgeStart(chars));
  return [
    ...chars.slice(0, start).map(escapeProfileNameChar),
    ...chars.slice(start, end),
    ...chars.slice(end).map(escapeProfileNameChar),
  ].join('');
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
