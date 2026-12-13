import type { InvalidSearchProfileError } from '../modules/discovery/index.js';
import { CliError } from './cli-error.js';

const UNSAFE_TERMINAL_CHARS =
  /[\p{Cc}\u061c\u180e\u200b\u200e\u200f\u2028\u2029\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/gu;

/** Rewrite control and invisible characters as `\uXXXX`, leaving printable text as typed. */
export function escapeTerminalText(value: string): string {
  return value.replace(
    UNSAFE_TERMINAL_CHARS,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

/** Render stored profile errors consistently for CLI users. */
export function formatInvalidProfileError(
  error: InvalidSearchProfileError,
  profile: { id: string; name: string },
): CliError {
  return new CliError(
    error.message
      .replace(
        `Search profile "${profile.id}"`,
        () => `Search profile "${escapeTerminalText(profile.name)}"`,
      )
      .replace(/\s*\n\s*/g, ' '),
  );
}

/** Reject control characters in CLI option values (ignoring surrounding whitespace). */
export function rejectControlChars(value: string, field: string): void {
  if (/\p{Cc}/u.test(value.trim()))
    throw new CliError(`${field} cannot contain control characters.`);
}
