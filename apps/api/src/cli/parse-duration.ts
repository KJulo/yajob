import { CliError } from './cli-error.js';

/** Parse a positive whole duration in minutes, hours, days or weeks. */
export function parseDuration(text: string): number {
  const match = /^(\d+)([mhdw])$/.exec(text);
  if (match === null)
    throw new CliError(`Invalid duration ${JSON.stringify(text)}. Use e.g. 30m, 24h, 7d or 2w.`);
  const units: Record<string, number> = { m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };
  const result = Number(match[1]) * (units[match[2] ?? ''] ?? 0);
  if (!Number.isSafeInteger(result) || result <= 0)
    throw new CliError(`Invalid duration ${JSON.stringify(text)}. Use e.g. 30m, 24h, 7d or 2w.`);
  return result;
}
