import { z } from 'zod';

import { JobSourceSchema } from './job-source.js';
import { SearchFilterSchema } from './search-query.js';

/**
 * Restriction of an opt-in restricted source: a site whose terms of service or `robots.txt`
 * restrict automated access (see "Opt-in restricted sources" in CONTRIBUTING.md). Such a source is
 * disabled unless the user enables it by name, and the CLI and dashboard show `notice` before it
 * runs.
 */
export const JobSourceRestrictionSchema = z.object({
  /**
   * Warning shown before the source runs. It names the restriction and the risks (blocked IP or
   * account, breach of the site's terms), in plain English.
   */
  notice: z.string().trim().min(1),
});

export type JobSourceRestriction = z.infer<typeof JobSourceRestrictionSchema>;

/** Static facts about a job source, declared by its provider. */
export const JobSourceMetadataSchema = z.object({
  source: JobSourceSchema,
  /** Name shown to the user and used for attribution, e.g. `"Get on Board"`. */
  displayName: z.string().trim().min(1),
  /** Home page of the source, linked next to its jobs to credit it (GetOnBrd ToS 7.1(a)). */
  url: z.url({ protocol: /^https?$/ }),
  /** `null` for a source that allows automated access; set for an opt-in restricted source. */
  restriction: JobSourceRestrictionSchema.nullable(),
  /** Query filters the source applies on its side. The core applies all of them again anyway. */
  serverFilters: z.array(SearchFilterSchema),
  /**
   * Hide a job when no run has seen it for this many hours, or `null` for no limit. GetOnBrd's
   * terms ask for data refreshed at least every 24 hours, so its provider declares `24`.
   */
  staleAfterHours: z.number().int().positive().nullable(),
});

export type JobSourceMetadata = z.infer<typeof JobSourceMetadataSchema>;
