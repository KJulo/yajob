import {
  expandKeywords,
  type KeywordProfile,
  type SearchQuery,
  SearchQuerySchema,
  type WorkMode,
  WorkModeSchema,
} from '@yajob/shared';
import { z } from 'zod';

import type { SearchProfile } from '../../../database/index.js';

/** A `SearchProfile` row with its JSON columns validated. */
export interface ParsedSearchProfile extends KeywordProfile {
  readonly id: string;
  readonly name: string;
  readonly includeKeywords: readonly string[];
  readonly excludeKeywords: readonly string[];
  readonly location: string | null;
  readonly workModes: readonly WorkMode[];
}

const keywordList = z.array(z.string());

const SearchProfileColumnsSchema = z.object({
  includeKeywords: keywordList,
  excludeKeywords: keywordList,
  workModes: z.array(WorkModeSchema),
});

/** The search profile does not exist. */
export class SearchProfileNotFoundError extends Error {
  override readonly name = 'SearchProfileNotFoundError';

  constructor(readonly searchProfileId: string) {
    super(`Search profile "${searchProfileId}" does not exist.`);
  }
}

/** The search profile's stored columns cannot be searched with (bad JSON shape, no keywords). */
export class InvalidSearchProfileError extends Error {
  override readonly name = 'InvalidSearchProfileError';

  constructor(
    readonly searchProfileId: string,
    reason: string,
  ) {
    super(`Search profile "${searchProfileId}" cannot be searched with: ${reason}`);
  }
}

/** Validates the JSON columns of a stored profile (`docs/data-model.md`: services check them). */
export function parseSearchProfile(row: SearchProfile): ParsedSearchProfile {
  const columns = SearchProfileColumnsSchema.safeParse({
    includeKeywords: row.includeKeywords,
    excludeKeywords: row.excludeKeywords,
    workModes: row.workModes,
  });
  if (!columns.success) {
    throw new InvalidSearchProfileError(row.id, z.prettifyError(columns.error));
  }
  const location = row.location?.trim() ?? '';
  return {
    id: row.id,
    name: row.name,
    ...columns.data,
    location: location === '' ? null : location,
  };
}

/**
 * The query every provider receives for a profile: its include keywords expanded by the keyword
 * engine (synonyms, EN/ES variants), its location and work modes. Profiles have no age filter yet,
 * so `postedWithinDays` is `null`.
 */
export function buildSearchQuery(profile: ParsedSearchProfile): SearchQuery {
  const keywords = expandKeywords(profile.includeKeywords);
  if (keywords.length === 0) {
    throw new InvalidSearchProfileError(profile.id, 'it has no include keywords.');
  }
  return SearchQuerySchema.parse({
    keywords,
    location: profile.location,
    workModes: [...profile.workModes],
    postedWithinDays: null,
  });
}
