/**
 * Option parser for list values: splits on commas, trims, drops empty items and appends to what
 * earlier occurrences of the option collected, so `--include a,b --include c` gives `[a, b, c]`.
 */
export function collectList(value: string, previous: readonly string[] = []): string[] {
  return [
    ...previous,
    ...value
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item !== ''),
  ];
}
