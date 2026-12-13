import {
  compileKeywordMatcher,
  type KeywordMatchResult,
  type KeywordProfile,
  type NormalizedJob,
  normalizeKeywords,
  type SearchFilter,
  type SearchQuery,
} from '@yajob/shared';

/** Why a job was left out of a run. */
export type JobRejection = 'keywords' | 'work_mode' | 'location' | 'posted_within';

export type JobFilterResult =
  | { readonly accepted: true; readonly match: KeywordMatchResult }
  | { readonly accepted: false; readonly reason: JobRejection };

export type JobFilter = (job: NormalizedJob, skipIncludes?: boolean) => JobFilterResult;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The core's filter for one profile and one source. Providers only apply the filters listed in
 * their `serverFilters`, so every normalized job goes through this before it is stored:
 *
 * - **Keywords:** the profile's compiled keyword matcher (YAJ-13). Its `matchedKeywords` and
 *   `relevanceScore` are what `JobOfferMatch` stores.
 * - **Work mode:** a job whose work mode is known must be one of `query.workModes` (empty accepts
 *   any). An unknown work mode (`null`, as on every LinkedIn guest page) is kept: YaJob never
 *   discards a job for data its source does not publish.
 * - **Posted within:** a job whose publication date is known must be recent enough.
 * - **Location:** only when the source does not apply it on its side (its search semantics are
 *   better than text matching). Each query token must appear, accent- and case-insensitive, in the job's location text
 *   or in a single parsed place. Jobs without location data are
 *   kept, and so are remote jobs, whose places list who may apply rather than where the job is.
 */
export function createJobFilter(
  profile: KeywordProfile,
  query: SearchQuery,
  serverFilters: readonly SearchFilter[],
  now: () => Date = () => new Date(),
): JobFilter {
  const matcher = compileKeywordMatcher(profile);
  const workModes = new Set(query.workModes);
  const location =
    query.location === null || serverFilters.includes('location')
      ? null
      : normalizeKeywords(query.location).split(' ').filter(Boolean);

  return (job, skipIncludes = false) => {
    if (job.workMode !== null && workModes.size > 0 && !workModes.has(job.workMode)) {
      return { accepted: false, reason: 'work_mode' };
    }
    if (query.postedWithinDays !== null && job.published !== null) {
      const exactCutoff = now().getTime() - query.postedWithinDays * DAY_MS;
      const cutoff =
        job.published.precision === 'day' ? Math.floor(exactCutoff / DAY_MS) * DAY_MS : exactCutoff;
      if (job.published.at.getTime() < cutoff) {
        return { accepted: false, reason: 'posted_within' };
      }
    }
    if (location !== null && location.length > 0 && !matchesLocation(job, location)) {
      return { accepted: false, reason: 'location' };
    }
    const match = matcher(job);
    if (match.excludedBy.length > 0 || (!skipIncludes && !match.matches)) {
      return { accepted: false, reason: 'keywords' };
    }
    return { accepted: true, match };
  };
}

function matchesLocation(job: NormalizedJob, parts: readonly string[]): boolean {
  if (job.workMode === 'remote') return true;
  const groups = [
    [job.locationRaw],
    ...job.locations.map((place) => [place.city, place.region, place.country]),
  ].map((group) => {
    const fields = group.filter((text): text is string => text !== null);
    return [...fields, fields.join(' ')].map((text) => ` ${normalizeKeywords(text)} `);
  });
  if (groups.every((group) => group.every((text) => text.trim() === ''))) return true;
  return groups.some((group) =>
    parts.every((part) => group.some((text) => text.includes(` ${part} `))),
  );
}
