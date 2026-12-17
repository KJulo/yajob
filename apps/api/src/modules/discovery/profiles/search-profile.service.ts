import { Injectable } from '@nestjs/common';
import {
  compileKeywordMatcher,
  expandKeywords,
  type WorkMode,
  WorkModeSchema,
} from '@yajob/shared';
import { z } from 'zod';

import { Prisma, PrismaService, type SearchProfile } from '../../../database/index.js';
import {
  buildSearchQuery,
  InvalidSearchProfileError,
  type ParsedSearchProfile,
  parseSearchProfile,
  SearchProfileNotFoundError,
} from '../scrape/search-profile.js';
import { KeywordSchema, uniqueIgnoringCase } from '../shared/keyword.schema.js';
import {
  escapeTerminalText,
  hasControlChars,
  hasUnsafeTextChars,
  trimAsciiWhitespace,
} from '../../../text/unsafe-chars.js';

const MAX_NAME_LENGTH = 80;

/** What a new search profile is made of. Keywords are trimmed and de-duplicated (ignoring case). */
export const SearchProfileInputSchema = z
  .object({
    name: z
      .string()
      .refine((name) => !hasUnsafeTextChars(trimAsciiWhitespace(name)), {
        error: 'The name cannot contain invisible or control characters.',
        abort: true,
      })
      .trim()
      .min(1, 'The name cannot be empty.')
      .max(
        MAX_NAME_LENGTH,
        `The name cannot be longer than ${String(MAX_NAME_LENGTH)} characters.`,
      ),
    includeKeywords: z
      .array(KeywordSchema)
      .transform(uniqueIgnoringCase)
      .pipe(z.array(z.string()).min(1, 'A profile needs at least one include keyword.')),
    excludeKeywords: z.array(KeywordSchema).default([]).transform(uniqueIgnoringCase),
    location: z
      .string()
      .refine((location) => !hasUnsafeTextChars(trimAsciiWhitespace(location)), {
        error: 'The location cannot contain invisible or control characters.',
        abort: true,
      })
      .trim()
      .nullish()
      .transform((location) => (location === '' || location === undefined ? null : location)),
    workModes: z
      .array(WorkModeSchema)
      .default([])
      .transform((modes) => [...new Set(modes)]),
  })
  .superRefine((profile, context) => {
    const both = overlappingKeywords(profile.includeKeywords, profile.excludeKeywords);
    if (both.length > 0) {
      context.addIssue({
        code: 'custom',
        path: ['excludeKeywords'],
        message: `A keyword cannot be both searched for and excluded: ${both.join(', ')}.`,
      });
    }
  });

export type SearchProfileInput = z.input<typeof SearchProfileInputSchema>;

/**
 * The exclude keywords that would discard a job titled with one of the terms a scrape searches
 * for (the include keywords and their expanded variants). Such a profile finds jobs only to drop
 * them, e.g. including "React Developer" while excluding "Developer" or its synonym "Engineer".
 * Uses the keyword matcher itself, so the check follows the same folding as the scrape filter.
 */
export function overlappingKeywords(
  includeKeywords: readonly string[],
  excludeKeywords: readonly string[],
): string[] {
  if (excludeKeywords.length === 0) return [];
  const match = compileKeywordMatcher({ includeKeywords: [], excludeKeywords });
  const terms = new Set([...includeKeywords, ...expandKeywords(includeKeywords)]);
  const discarding = new Set<string>();
  for (const title of terms) {
    for (const keyword of match({ title, tags: [], description: null }).excludedBy) {
      discarding.add(keyword);
    }
  }
  return excludeKeywords.filter((keyword) => discarding.has(keyword));
}

/** A listed profile: parsed, or the reason its stored columns cannot be read. */
export type SearchProfileListEntry =
  | { readonly ok: true; readonly profile: ParsedSearchProfile; readonly row: SearchProfile }
  | {
      readonly ok: false;
      readonly id: string;
      readonly name: string;
      readonly error: InvalidSearchProfileError;
    };

/** The profile input is not valid (empty name, no include keywords, bad work mode…). */
export class SearchProfileValidationError extends Error {
  override readonly name = 'SearchProfileValidationError';

  constructor(readonly issues: readonly string[]) {
    super(issues.join(' '));
  }
}

/** `ref` matches several profiles: one's id and another's name, or names differing only in case. */
export class AmbiguousSearchProfileError extends Error {
  override readonly name = 'AmbiguousSearchProfileError';

  constructor(readonly ref: string) {
    super(
      `"${ref}" matches more than one search profile (an id and a name, or names that differ only in case); use the exact name or id.`,
    );
  }
}

/** Another profile already has this name (names are compared ignoring case). */
export class SearchProfileNameTakenError extends Error {
  override readonly name = 'SearchProfileNameTakenError';

  constructor(readonly profileName: string) {
    super(`A search profile named "${escapeTerminalText(profileName)}" already exists.`);
  }
}

/**
 * Search profile management: the keywords and filters `ScrapeRunService` searches with. Profiles
 * are addressed by name (ignoring case) or by id, and names are unique ignoring case, so
 * a command given "frontend" finds "Frontend". Uniqueness ignoring case is checked by the
 * creating transaction, which does not lock out another process creating a name that differs
 * only in case (the index only enforces exact names). That race is accepted for a single-user
 * local instance.
 */
@Injectable()
export class SearchProfileService {
  constructor(private readonly prisma: PrismaService) {}

  /** Parses stored criteria and rejects control characters. */
  parseRow(row: SearchProfile): ParsedSearchProfile {
    return parseManagedSearchProfile(row);
  }

  /** Validates `input` and stores a new profile. */
  async create(input: SearchProfileInput): Promise<ParsedSearchProfile> {
    const parsed = SearchProfileInputSchema.safeParse(input);
    if (!parsed.success) {
      throw new SearchProfileValidationError(parsed.error.issues.map((issue) => issue.message));
    }
    const data = parsed.data;
    try {
      const row = await this.prisma.$transaction(async (tx) => {
        const [taken] = await findNameMatchesIgnoringCase(tx, data.name);
        if (taken !== undefined) {
          throw new SearchProfileNameTakenError(taken.name);
        }
        // A name equal to another profile's id (names are compared ignoring case) would make
        // that id ambiguous.
        const ids = [...new Set([data.name, foldCase(data.name)])];
        if ((await tx.searchProfile.count({ where: { id: { in: ids } } })) > 0) {
          throw new SearchProfileValidationError([
            `"${data.name}" is the id of another search profile; choose another name.`,
          ]);
        }
        return tx.searchProfile.create({ data });
      });
      return parseSearchProfile(row);
    } catch (error) {
      // The unique index still guards an exact-name race between two processes.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        // Another process stored this exact name in between, so the attempted spelling is the
        // stored one.
        throw new SearchProfileNameTakenError(data.name);
      }
      throw error;
    }
  }

  /**
   * Every profile, sorted by name. A profile whose stored columns are broken is listed with its
   * error instead of failing the whole list.
   */
  async list(): Promise<SearchProfileListEntry[]> {
    const rows = await this.prisma.searchProfile.findMany();
    // Sorted here: database collations differ between SQLite and PostgreSQL.
    rows.sort(
      (a, b) =>
        NAME_ORDER.compare(foldCase(a.name), foldCase(b.name)) ||
        NAME_ORDER.compare(a.name, b.name),
    );
    return rows.map((row) => {
      try {
        const profile = parseManagedSearchProfile(row);
        // Same check as a scrape: the include keywords must give at least one search term.
        buildSearchQuery(profile);
        return { ok: true, profile, row };
      } catch (error) {
        if (error instanceof InvalidSearchProfileError) {
          return { ok: false, id: row.id, name: row.name, error };
        }
        throw error;
      }
    });
  }

  /** The stored row of the profile named (ignoring case) or identified by `ref`. */
  async findRow(ref: string): Promise<SearchProfile> {
    const row = await findByRef(this.prisma, ref);
    if (row === null) {
      throw new SearchProfileNotFoundError(ref.trim());
    }
    return row;
  }

  /** The profile named (ignoring case) or identified by `ref`, with its columns validated. */
  async find(ref: string): Promise<ParsedSearchProfile> {
    return parseManagedSearchProfile(await this.findRow(ref));
  }

  /**
   * Deletes a profile. Its matches go with it; its scrape runs stay as history without a profile.
   * Resolves what was deleted and how many matches went with it.
   */
  async remove(ref: string): Promise<{ id: string; name: string; matches: number }> {
    // One transaction, so the reported count is the number of matches the cascade deletes.
    return this.prisma.$transaction(async (tx) => {
      const row = await findByRef(tx, ref);
      if (row === null) {
        throw new SearchProfileNotFoundError(ref.trim());
      }
      const matches = await tx.jobOfferMatch.count({ where: { searchProfileId: row.id } });
      await tx.searchProfile.delete({ where: { id: row.id } });
      return { id: row.id, name: row.name, matches };
    });
  }
}

/**
 * The profile identified by `ref` or named `ref` ignoring case. New names cannot equal an existing
 * id, but older rows could; a ref that is one profile's id and another's name is refused.
 */
async function findByRef(
  prisma: Pick<Prisma.TransactionClient, 'searchProfile'>,
  ref: string,
): Promise<SearchProfile | null> {
  const wanted = ref.trim();
  if (wanted === '') return null;
  const byId = await prisma.searchProfile.findUnique({ where: { id: wanted } });
  const byName = await findByNameIgnoringCase(prisma, wanted);
  if (byId !== null && byName !== null && byId.id !== byName.id) {
    throw new AmbiguousSearchProfileError(wanted);
  }
  return byId ?? byName;
}

/**
 * Validates a parsed (or overridden effective) stored profile: trims and deduplicates keywords and
 * location, and rejects control characters (`\p{Cc}`). Pre-existing rows with non-control invisible
 * characters or unsafe names remain loadable (and are escaped when printed) so upgrades do not
 * strand existing profiles and their saved matches.
 */
export function validateManagedSearchProfile(profile: ParsedSearchProfile): ParsedSearchProfile {
  const rawInclude = profile.includeKeywords
    .map((keyword) => keyword.trim())
    .filter((keyword) => keyword !== '');
  const rawExclude = profile.excludeKeywords
    .map((keyword) => keyword.trim())
    .filter((keyword) => keyword !== '');
  const badInclude = rawInclude.find(hasControlChars);
  if (badInclude !== undefined) {
    throw new InvalidSearchProfileError(
      profile.id,
      `include keyword ${escapeTerminalText(JSON.stringify(badInclude))} contains control characters.`,
    );
  }
  const badExclude = rawExclude.find(hasControlChars);
  if (badExclude !== undefined) {
    throw new InvalidSearchProfileError(
      profile.id,
      `exclude keyword ${escapeTerminalText(JSON.stringify(badExclude))} contains control characters.`,
    );
  }
  const trimmedLocation = profile.location?.trim() ?? '';
  const location = trimmedLocation === '' ? null : trimmedLocation;
  if (location !== null && hasControlChars(location)) {
    throw new InvalidSearchProfileError(
      profile.id,
      `location ${escapeTerminalText(JSON.stringify(location))} contains control characters.`,
    );
  }
  const includeKeywords = uniqueIgnoringCase(rawInclude);
  const excludeKeywords = uniqueIgnoringCase(rawExclude);
  return {
    ...profile,
    includeKeywords,
    excludeKeywords,
    location,
  };
}

/** Returns the validated profile, or `null` when its stored fields are invalid. */
export function tryValidateManagedSearchProfile(
  profile: ParsedSearchProfile,
): ParsedSearchProfile | null {
  try {
    return validateManagedSearchProfile(profile);
  } catch (error) {
    if (error instanceof InvalidSearchProfileError) return null;
    throw error;
  }
}

/** Reject unsafe stored criteria as well as new input. */
export function parseManagedSearchProfile(row: SearchProfile): ParsedSearchProfile {
  return validateManagedSearchProfile(parseSearchProfile(row));
}

/** Accepted work modes for profile input, in their stored spelling. */
export const PROFILE_WORK_MODES: readonly WorkMode[] = WorkModeSchema.options;

/** Fixed locale, so the list order does not depend on the machine. */
const NAME_ORDER = new Intl.Collator('en-US');

function foldCase(text: string): string {
  return text.toLocaleLowerCase('en-US');
}

/**
 * Name lookup ignoring case. Comparing in the database would need a collation, which is not
 * portable between SQLite and PostgreSQL (`docs/data-model.md`), and there are only a handful of
 * profiles, so names are compared here.
 */
async function findNameMatchesIgnoringCase(
  prisma: Pick<Prisma.TransactionClient, 'searchProfile'>,
  name: string,
): Promise<{ id: string; name: string }[]> {
  const exact = await prisma.searchProfile.findUnique({
    where: { name },
    select: { id: true, name: true },
  });
  if (exact !== null) return [exact];
  const wanted = foldCase(name);
  const rows = await prisma.searchProfile.findMany({ select: { id: true, name: true } });
  return rows
    .filter((row) => foldCase(row.name) === wanted)
    .sort((a, b) => NAME_ORDER.compare(a.name, b.name));
}

async function findByNameIgnoringCase(
  prisma: Pick<Prisma.TransactionClient, 'searchProfile'>,
  name: string,
): Promise<SearchProfile | null> {
  const exact = await prisma.searchProfile.findUnique({ where: { name } });
  if (exact !== null) return exact;
  const wanted = foldCase(name);
  const rows = await prisma.searchProfile.findMany({ select: { id: true, name: true } });
  const matches = rows.filter((row) => foldCase(row.name) === wanted);
  if (matches.length > 1) {
    throw new AmbiguousSearchProfileError(name);
  }
  const match = matches[0];
  if (match === undefined) return null;
  const row = await prisma.searchProfile.findUnique({ where: { id: match.id } });
  if (row === null || foldCase(row.name) !== wanted) return null;
  return row;
}
