import type { InvalidSearchProfileError } from '../modules/discovery/index.js';
import { CliError } from './cli-error.js';

/** Render stored profile errors consistently for CLI users. */
export function formatInvalidProfileError(
  error: InvalidSearchProfileError,
  profile: { id: string; name: string },
): CliError {
  return new CliError(
    error.message
      .replace(
        `Search profile "${profile.id}"`,
        () => `Search profile "${JSON.stringify(profile.name).slice(1, -1)}"`,
      )
      .replace(/\s*\n\s*/g, ' '),
  );
}

/** Reject control characters in CLI option values (ignoring surrounding whitespace). */
export function rejectControlChars(value: string, field: string): void {
  if (/\p{Cc}/u.test(value.trim()))
    throw new CliError(`${field} cannot contain control characters.`);
}
