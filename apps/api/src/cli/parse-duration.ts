import { escapeTerminalText } from '../modules/discovery/index.js';
import { CliError } from './cli-error.js';

const UNIT_MS = {
  m: 60 * 1000,
  h: 60 * 60 * 1000,
  d: 24 * 60 * 60 * 1000,
  w: 7 * 24 * 60 * 60 * 1000,
} as const;

type DurationUnit = keyof typeof UNIT_MS;

const DURATION_PATTERN = /^([1-9]\d*)([mhdw])$/;
/** Cap durations so subtracting from `Date.now()` never overflows JavaScript's `Date` range. */
const MAX_DURATION_MS = 1000 * 365 * UNIT_MS.d;

/**
 * Parses a human duration such as `30m`, `24h`, `7d` or `2w` into milliseconds.
 * Rejects zero, negative, fractional, unknown units or oversized values with a `CliError`.
 */
export function parseDuration(text: string): number {
  const trimmed = text.trim();
  const match = DURATION_PATTERN.exec(trimmed);
  if (match === null) {
    throw new CliError(
      `Invalid duration "${escapeTerminalText(text)}". Expected a positive integer followed by m, h, d or w (for example: 30m, 24h, 7d, 2w).`,
    );
  }

  const amount = Number(match[1]);
  const unit = match[2] as DurationUnit;
  const milliseconds = amount * UNIT_MS[unit];

  if (!Number.isSafeInteger(milliseconds) || milliseconds > MAX_DURATION_MS) {
    throw new CliError(`Duration "${escapeTerminalText(text)}" is too large.`);
  }

  return milliseconds;
}
