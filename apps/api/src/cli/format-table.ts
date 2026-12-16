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
 * Matches a non-space whitespace character, blank filler, or existing Unicode escape with either
 * uppercase or lowercase hex digits,
 * followed by non-whitespace zero-width or unsafe code points. The tail is handled before NFC so
 * marks cannot attach to or compose with the final hex digit of either kind of escape.
 */
const PROFILE_NAME_ESCAPED_RUN = new RegExp(
  String.raw`(\\u(?:[0-9a-fA-F]{4}|\{[0-9a-fA-F]+\})|[\p{White_Space}--[\u0020]]|${BLANK_FILLER_CHARS.source})([[\p{Cc}\p{Cf}\p{Cs}\p{Mn}\p{Me}\u1160-\u11FF\uD7B0-\uD7FF]--\p{White_Space}]*)`,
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
const VARIATION_SELECTOR = /^[\uFE00-\uFE0F\u{E0100}-\u{E01EF}]$/u;
const MONGOLIAN_FVS = /^[\u180B-\u180D\u180F]$/u;
const MONGOLIAN_LETTER = /^[[\p{Script=Mongolian}]&&\p{L}]$/v;
const IDEOGRAPHIC = /^\p{Ideographic}$/u;
const RGI_EMOJI = /^\p{RGI_Emoji}$/v;
const KEYCAP_BASE = /^[0-9#*]$/u;
/**
 * Emoji-presentation bases with text sequences in Unicode 16.0.0's
 * emoji-variation-sequences.txt, checked against Node 24. RGI_Emoji (as also used by display-width.ts) supplies the
 * text-default bases with emoji sequences, following Node's Unicode version; keycaps need their
 * enclosing mark. Emoji-default bases with text sequences have no corresponding property.
 * StandardizedVariants.txt and the Ideographic Variation Database are too large to embed for
 * display-only escapes, so ideographic compatibility variants and IVS are allowed by range,
 * including unregistered combinations. Non-ideographic standardized variants are escaped because
 * terminals rarely display their glyph variants.
 */
export const EMOJI_DEFAULT_VARIATION_BASES =
  /^[\u231A-\u231B\u23E9-\u23EC\u23F0\u23F3\u25FD-\u25FE\u2614-\u2615\u2648-\u2653\u267F\u2693\u26A1\u26AA-\u26AB\u26BD-\u26BE\u26C4-\u26C5\u26CE\u26D4\u26EA\u26F2-\u26F3\u26F5\u26FA\u26FD\u2705\u270A-\u270B\u2728\u274C\u274E\u2753-\u2755\u2757\u2795-\u2797\u27B0\u27BF\u2B1B-\u2B1C\u2B50\u2B55\u{1F004}\u{1F21A}\u{1F22F}\u{1F30D}-\u{1F30F}\u{1F315}\u{1F31C}\u{1F378}\u{1F393}\u{1F3A7}\u{1F3AC}-\u{1F3AE}\u{1F3C2}\u{1F3C4}\u{1F3C6}\u{1F3CA}\u{1F3E0}\u{1F3ED}\u{1F408}\u{1F415}\u{1F41F}\u{1F426}\u{1F442}\u{1F446}-\u{1F449}\u{1F44D}-\u{1F44E}\u{1F453}\u{1F46A}\u{1F47D}\u{1F4A3}\u{1F4B0}\u{1F4B3}\u{1F4BB}\u{1F4BF}\u{1F4CB}\u{1F4DA}\u{1F4DF}\u{1F4E4}-\u{1F4E6}\u{1F4EA}-\u{1F4ED}\u{1F4F7}\u{1F4F9}-\u{1F4FB}\u{1F508}\u{1F50D}\u{1F512}-\u{1F513}\u{1F550}-\u{1F567}\u{1F610}\u{1F687}\u{1F68D}\u{1F691}\u{1F694}\u{1F698}\u{1F6AD}\u{1F6B2}\u{1F6B9}-\u{1F6BA}\u{1F6BC}]$/u;
const PRINTABLE_ASCII = /^[\u0020-\u007E]$/u;
const LATIN = /^\p{Script=Latin}$/u;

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
 * points, `\u{xxxxx}` above the BMP), the same format used by `profile show`/`remove`. List-only
 * escapes of ZWJ, ZWNJ, and variation selectors are for display and cannot be typed back into
 * `profile show` as the original name.
 */
function escapeProfileNameChar(char: string): string {
  const code = char.codePointAt(0) ?? 0;
  return code > 0xffff ? `\\u{${code.toString(16)}}` : `\\u${code.toString(16).padStart(4, '0')}`;
}

/**
 * Keeps an existing escape or escapes a blank, then escapes its zero-width tail while dropping
 * unsafe code points as `UNSAFE_TERMINAL_CHARS` would.
 */
function escapeProfileNameRun(_run: string, lead: string, tail: string): string {
  let out = lead.startsWith('\\') ? lead : escapeProfileNameChar(lead);
  for (const char of tail) {
    if (!SINGLE_UNSAFE_TERMINAL_CHAR.test(char)) out += escapeProfileNameChar(char);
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
 * Sanitizes columns such as profile names where exact spacing matters. First, non-ASCII-space
 * whitespace and blank fillers are escaped in `escapeTerminalText`'s format (`\u00a0`, `\u2800`,
 * `\u{xxxxx}`); zero-width tails after these blanks or existing escapes are also escaped, while
 * unsafe characters in those tails are dropped. Then unsafe controls and format characters are
 * stripped as in `sanitizeTerminalCell`, and the text is normalized to NFC. Finally, leading
 * zero-width characters and trailing standalone ZWJ/ZWNJ runs are escaped. A joiner is also escaped
 * when its nearest preceding or following non-zero-width code point is printable ASCII or Latin;
 * joiners between Greek or Cyrillic letters remain a known limit. Variation selectors are escaped
 * unless directly following their base in a recognized emoji, keycap, or ideographic sequence.
 * Mongolian free variation selectors are kept directly after a Mongolian letter. Any zero-width run
 * following an escaped code point is also escaped. These joiner and selector escapes are display-only
 * and cannot be typed back into `profile show` as the original name, though their escape format is
 * the same as `profile show`/`remove`. Other combining marks remain intact unless they follow an
 * escaped code point. Nothing is
 * trimmed, U+0020 is never collapsed, and the output is printable text that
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
  const nextVisible: string[] = [];
  let next = '';
  for (let index = chars.length - 1; index >= 0; index -= 1) {
    nextVisible[index] = next;
    const char = chars[index] ?? '';
    if (!isZeroWidthCodePoint(char)) next = char;
  }
  let base = '';
  let escapingZeroWidthRun = false;
  return chars
    .map((char, index) => {
      const following = nextVisible[index] ?? '';
      const zeroWidth = isZeroWidthCodePoint(char);
      const joiner = char === '\u200C' || char === '\u200D';
      const escape =
        index < start ||
        index >= end ||
        (escapingZeroWidthRun && zeroWidth) ||
        (joiner &&
          (PRINTABLE_ASCII.test(base) ||
            LATIN.test(base) ||
            PRINTABLE_ASCII.test(following) ||
            LATIN.test(following))) ||
        (VARIATION_SELECTOR.test(char) &&
          !(
            chars[index - 1] === base &&
            ((char === '\uFE0F' &&
              (RGI_EMOJI.test(base + char) ||
                EMOJI_DEFAULT_VARIATION_BASES.test(base) ||
                (KEYCAP_BASE.test(base) && chars[index + 1] === '\u20E3'))) ||
              (char === '\uFE0E' && EMOJI_DEFAULT_VARIATION_BASES.test(base)) ||
              ((char === '\uFE00' ||
                char === '\uFE01' ||
                char === '\uFE02' ||
                (char.codePointAt(0) ?? 0) >= 0xe0100) &&
                IDEOGRAPHIC.test(base)))
          )) ||
        (MONGOLIAN_FVS.test(char) && !(chars[index - 1] === base && MONGOLIAN_LETTER.test(base)));
      escapingZeroWidthRun = escape;
      if (!zeroWidth) base = char;
      return escape ? escapeProfileNameChar(char) : char;
    })
    .join('');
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
