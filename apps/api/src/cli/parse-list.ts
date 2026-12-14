/** One UTF-16 code unit trimmed from list items; every member is a single BMP code unit. */
const LIST_EDGE_WHITESPACE = /^[\p{Zs}\t\r\n]$/u;

/**
 * Trims leading and trailing `\p{Zs}`, `\t`, `\r` and `\n` by scanning indices from both ends, in
 * linear time however much whitespace an item holds.
 */
function trimListItem(item: string): string {
  let start = 0;
  let end = item.length;
  while (start < end && LIST_EDGE_WHITESPACE.test(item.charAt(start))) start += 1;
  while (end > start && LIST_EDGE_WHITESPACE.test(item.charAt(end - 1))) end -= 1;
  return item.slice(start, end);
}

/**
 * Option parser for list values: splits on commas, trims surrounding ASCII whitespace and Unicode
 * space separators (`\p{Zs}`), drops empty items and appends to what earlier occurrences of the
 * option collected, so `--include a,b --include c` gives `[a, b, c]`.
 */
export function collectList(value: string, previous: readonly string[] = []): string[] {
  return [
    ...previous,
    ...value
      .split(',')
      .map(trimListItem)
      .filter((item) => item !== ''),
  ];
}
