import { normalizeKeywords } from '@yajob/shared';
import { z } from 'zod';

import { hasUnsafeTextChars, trimAsciiWhitespace } from '../../../text/unsafe-chars.js';

const MAX_KEYWORD_LENGTH = 100;

/** A single search keyword: trimmed, non-empty, searchable, and bounded in length. */
export const KeywordSchema = z
  .string()
  .refine((word) => !hasUnsafeTextChars(trimAsciiWhitespace(word)), {
    error: 'A keyword cannot contain invisible or control characters.',
    abort: true,
  })
  .trim()
  .min(1, { error: 'A keyword cannot be empty.', abort: true })
  // The keyword engine ignores punctuation; a keyword made only of it would match nothing.
  .refine((word) => normalizeKeywords(word) !== '', {
    error: (issue) => `Keyword "${String(issue.input).slice(0, 30)}" has no letters or digits.`,
    abort: true,
  })
  .refine((word) => word.length <= MAX_KEYWORD_LENGTH, {
    error: (issue) =>
      `Keyword "${String(issue.input).slice(0, 30)}…" is longer than ${String(MAX_KEYWORD_LENGTH)} characters.`,
  });

/** Keeps the first of the keywords the keyword engine reads as the same (case, accents, punctuation). */
export function uniqueIgnoringCase(words: readonly string[]): string[] {
  const seen = new Set<string>();
  return words.filter((word) => {
    const key = normalizeKeywords(word);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
