import { trimAsciiWhitespace } from '../modules/discovery/index.js';

/**
 * Option parser for list values: splits on commas, trims surrounding ASCII whitespace, drops empty
 * items and appends to what earlier occurrences of the option collected, so
 * `--include a,b --include c` gives `[a, b, c]`.
 */
export function collectList(value: string, previous: readonly string[] = []): string[] {
  return [
    ...previous,
    ...value
      .split(',')
      .map((item) => trimAsciiWhitespace(item))
      .filter((item) => item !== ''),
  ];
}
