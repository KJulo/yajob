import { trimAsciiWhitespace } from '../modules/discovery/index.js';

const SURROUNDING_SPACE_SEPARATORS = /^\p{Zs}+|\p{Zs}+$/gu;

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
      .map((item) => trimAsciiWhitespace(item).replace(SURROUNDING_SPACE_SEPARATORS, ''))
      .filter((item) => item !== ''),
  ];
}
