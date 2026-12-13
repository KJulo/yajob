import { displayWidth, truncateToDisplayWidth } from './display-width.js';

export interface FormatTableOptions {
  /**
   * Optional maximum terminal display width per column (`undefined` leaves a column uncapped).
   * Cells wider than their cap are truncated on grapheme-cluster boundaries.
   */
  readonly maxWidths?: readonly (number | undefined)[];
  /** Suffix appended to truncated cells (defaults to `'…'`). */
  readonly ellipsis?: string;
}

/**
 * Formats rows as a plain-text table: columns padded by terminal display width to their widest
 * cell and separated by two spaces, with no trailing whitespace. Optional `maxWidths` caps
 * individual columns without splitting grapheme clusters while keeping column alignment exact
 * even when a width-2 character does not fit at the boundary. The first row is usually the header.
 */
export function formatTable(
  rows: readonly (readonly string[])[],
  options?: FormatTableOptions,
): string[] {
  const maxWidths = options?.maxWidths;
  const ellipsis = options?.ellipsis ?? '…';

  const widths: number[] = [];
  const cells = rows.map((row) =>
    row.map((cell, column) => {
      const cap = maxWidths?.[column];
      const text = cap !== undefined ? truncateToDisplayWidth(cell, cap, ellipsis) : cell;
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
