/** Trim WHATWG ASCII whitespace without removing Unicode whitespace. */
export function trimAsciiWhitespace(value: string): string {
  // eslint-disable-next-line no-control-regex -- WHATWG ASCII whitespace.
  return value.replace(/^[\x09\x0a\x0c\x0d\x20]+|[\x09\x0a\x0c\x0d\x20]+$/g, '');
}
