const SURROUNDING_LIST_WHITESPACE = /^[\p{Zs}\t\r\n]+|[\p{Zs}\t\r\n]+$/gu;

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
      .map((item) => item.replace(SURROUNDING_LIST_WHITESPACE, ''))
      .filter((item) => item !== ''),
  ];
}
