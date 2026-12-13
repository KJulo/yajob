import type { JobOfferQueryFilter, JobProviderRegistry } from '../../modules/discovery/index.js';
import { CliError } from '../cli-error.js';
import { parseDuration } from '../parse-duration.js';

/** Raw filter flags shared by `yajob list` and `yajob export`. */
export interface RawOfferFilterOptions {
  readonly source?: readonly string[];
  readonly since?: string;
  readonly keyword?: readonly string[];
  readonly new?: boolean;
  readonly all?: boolean;
  readonly limit?: string;
}

export interface ResolveOfferFilterOptions {
  /** Fallback limit when `--limit` is omitted (e.g. 50 for `list`, omitted for `export`). */
  readonly defaultLimit?: number;
  /** Clock hook for deterministic tests; defaults to `() => new Date()`. */
  readonly now?: () => Date;
}

const POSITIVE_INT_PATTERN = /^[1-9]\d*$/;
/** Maximum 32-bit signed integer supported by Prisma's `take` clause. */
const MAX_LIMIT = 2_147_483_647;

export const OFFER_FILTER_HELP_FOOTER = `
Notes:
  By default, cross-source duplicates and unpublished offers are hidden. Pass --all to include them.
  --new shows only offers first found by the latest finished scrape of each source and existing
  (not deleted) profile (succeeded or partial runs; runs of deleted profiles and sources with no
  finished runs are ignored; offers inserted by a failed run never count as new).`;

/** Appends one raw CLI flag value onto an accumulated list (supports repeatable flags). */
export function collectOption(value: string, previous: string[] = []): string[] {
  return [...previous, value];
}

function parseSources(
  rawValues: readonly string[] | undefined,
  registry: JobProviderRegistry,
): string[] | undefined {
  if (rawValues === undefined || rawValues.length === 0) {
    return undefined;
  }

  const known = registry.sources().map((entry) => entry.metadata.source);
  const knownSet = new Set<string>(known);
  const parsed: string[] = [];

  for (const raw of rawValues) {
    const parts = raw.split(',').map((part) => part.trim());
    if (parts.some((part) => part === '')) {
      throw new CliError(
        `Empty source in --source "${raw}". Known sources: ${known.join(', ') || 'none'}.`,
      );
    }
    parsed.push(...parts);
  }

  const unknown = [...new Set(parsed.filter((source) => !knownSet.has(source)))];
  if (unknown.length > 0) {
    throw new CliError(
      `Unknown job source: ${unknown.join(', ')}. Known sources: ${known.join(', ') || 'none'}.`,
    );
  }

  return [...new Set(parsed)];
}

function parseKeywords(rawValues: readonly string[] | undefined): string[] | undefined {
  if (rawValues === undefined || rawValues.length === 0) {
    return undefined;
  }

  const parsed: string[] = [];
  for (const raw of rawValues) {
    const parts = raw.split(',').map((part) => part.trim());
    for (const part of parts) {
      if (part === '') {
        throw new CliError(`Empty keyword in --keyword "${raw}".`);
      }
      if (part.normalize('NFD').replace(/\p{M}/gu, '').trim() === '') {
        throw new CliError(`Invalid keyword "${part}": contains no searchable characters.`);
      }
    }
    parsed.push(...parts);
  }

  return parsed;
}

function parseLimit(raw: string | undefined, defaultLimit: number | undefined): number | undefined {
  if (raw === undefined) {
    return defaultLimit;
  }
  const trimmed = raw.trim();
  if (!POSITIVE_INT_PATTERN.test(trimmed)) {
    throw new CliError(`Invalid limit "${raw}". Expected a positive integer.`);
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value > MAX_LIMIT) {
    throw new CliError(`Limit "${raw}" is too large.`);
  }
  return value;
}

/** Validates raw CLI filter options and converts them into a `JobOfferQueryFilter`. */
export function resolveOfferQueryFilter(
  raw: RawOfferFilterOptions,
  registry: JobProviderRegistry,
  options: ResolveOfferFilterOptions = {},
): JobOfferQueryFilter {
  const sources = parseSources(raw.source, registry);
  const keywords = parseKeywords(raw.keyword);
  const limit = parseLimit(raw.limit, options.defaultLimit);

  let since: Date | undefined;
  if (raw.since !== undefined) {
    const durationMs = parseDuration(raw.since);
    const now = (options.now ?? (() => new Date()))();
    since = new Date(now.getTime() - durationMs);
  }

  return {
    ...(sources !== undefined && { sources }),
    ...(since !== undefined && { since }),
    ...(keywords !== undefined && { keywords }),
    ...(raw.new === true && { onlyNew: true }),
    ...(raw.all === true && { includeAll: true }),
    ...(limit !== undefined && { limit }),
  };
}
