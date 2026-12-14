import {
  escapeTerminalText,
  hasUnsafeTextChars,
  type InvalidSearchProfileError,
  trimAsciiWhitespace,
} from '../modules/discovery/index.js';
import { CliError } from './cli-error.js';

export { escapeTerminalText };

/** Render stored profile errors consistently for CLI users. */
export function formatInvalidProfileError(
  error: InvalidSearchProfileError,
  profile: { id: string; name: string },
): CliError {
  return new CliError(
    escapeTerminalText(
      error.message
        .replace(/\s*\n\s*/g, ' ')
        .replace(
          `Search profile "${profile.id}"`,
          () => `Search profile "${escapeTerminalText(profile.name)}"`,
        ),
    ),
  );
}

/** Reject invisible and control characters in CLI option values (ignoring surrounding ASCII whitespace). */
export function rejectUnsafeTextChars(value: string, field: string): void {
  if (hasUnsafeTextChars(trimAsciiWhitespace(value)))
    throw new CliError(`${field} cannot contain invisible or control characters.`);
}
