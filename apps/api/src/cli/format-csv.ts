/** UTF-8 Byte Order Mark so Excel and Sheets decode UTF-8 (accents, ñ) reliably. */
export const UTF8_BOM = '\uFEFF';

export type CsvCell = string | number | null | undefined;

const FORMULA_PREFIX = /^[=+\-@\t\r]/;
const NEEDS_QUOTES = /[",\r\n]/;

/**
 * Formats one CSV cell according to RFC 4180 with spreadsheet formula-injection protection.
 * Cells starting with `=`, `+`, `-`, `@`, tab or CR are prefixed with `'`, and cells containing
 * `"`, `,`, CR or LF are enclosed in double quotes with inner quotes doubled.
 */
export function formatCsvCell(value: CsvCell): string {
  if (value === null || value === undefined) {
    return '';
  }
  let text = String(value);
  if (FORMULA_PREFIX.test(text)) {
    text = `'${text}`;
  }
  if (NEEDS_QUOTES.test(text)) {
    return `"${text.replaceAll('"', '""')}"`;
  }
  return text;
}

/**
 * Formats a header row and data rows as an RFC 4180 CSV document with CRLF (`\r\n`) line endings
 * and a leading UTF-8 BOM (`\uFEFF`).
 */
export function formatCsv(
  headers: readonly string[],
  rows: readonly (readonly CsvCell[])[],
): string {
  const lines = [headers, ...rows].map((row) => row.map(formatCsvCell).join(','));
  return `${UTF8_BOM}${lines.join('\r\n')}\r\n`;
}
