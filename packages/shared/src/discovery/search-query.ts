import { z } from 'zod';

import { WorkModeSchema } from './normalized-job.js';

/**
 * What a provider is asked to search for. The orchestrator builds it from a search profile (after
 * the keyword engine expanded the synonyms), and every enabled provider receives the same query.
 *
 * Providers apply on the server only the filters listed in their metadata
 * (`JobSourceMetadata.serverFilters`) and may ignore the rest: the core applies every filter again
 * on the normalized jobs, so a provider never has to emulate a filter its source lacks.
 */
export const SearchQuerySchema = z.object({
  /**
   * Search terms, already expanded (accents, synonyms, languages). The provider queries each one,
   * or combines them when the source supports it, and yields each job at most once per search.
   */
  keywords: z.array(z.string().trim().min(1)).min(1),
  /** Free-text location, e.g. `"Chile"`. `null` searches everywhere. */
  location: z.string().trim().min(1).nullable(),
  /** Accepted work modes. Empty accepts any, including jobs whose work mode is unknown. */
  workModes: z.array(WorkModeSchema),
  /** Only jobs published in the last N days. `null` means no limit. */
  postedWithinDays: z.number().int().positive().nullable(),
});

export type SearchQuery = z.infer<typeof SearchQuerySchema>;

/** Filters of a {@link SearchQuery} that a source can apply on its side (keywords always are). */
export const SEARCH_FILTERS = ['location', 'workMode', 'postedWithin'] as const;

export const SearchFilterSchema = z.enum(SEARCH_FILTERS);

export type SearchFilter = z.infer<typeof SearchFilterSchema>;
