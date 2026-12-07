import type { FullJob, JobSourceMetadata, NormalizedJob, SearchQuery } from '@yajob/shared';

/**
 * The contract every job source implements. A provider fetches postings from one job board and
 * maps them to {@link NormalizedJob}; the core (keyword engine, dedup, orchestrator) never sees a
 * source-specific type. How a provider parses its source (a `normalize<Source>Job(raw)` function
 * tested against fixtures, see CONTRIBUTING.md) is its own business.
 *
 * There are two kinds, told apart by `fetchDetail`:
 *
 * - {@link SinglePhaseJobProvider}: the search results already hold every detail (GetOnBrd's
 *   expanded search), so `search()` yields `full` jobs and there is no `fetchDetail`.
 * - {@link TwoPhaseJobProvider}: the search results are listing cards (LinkedIn), so `search()`
 *   may yield `listing` jobs and `fetchDetail()` fetches one posting's detail payload. The
 *   orchestrator calls it only for postings it has not stored yet (or when re-checking a stored
 *   row), after deduplication, because requests are the scarce resource, and merges the detail onto
 *   the listing or stored job with `mergeJobDetail()` so listing-only fields are preserved.
 *
 * Providers are Nest providers marked with `@RegisterJobProvider()`; see `JobProviderRegistry`.
 */
export type JobProvider = SinglePhaseJobProvider | TwoPhaseJobProvider;

interface JobProviderBase {
  /** Static facts about the source: id, attribution, restriction, supported filters, TTL. */
  readonly metadata: JobSourceMetadata;
}

export interface SinglePhaseJobProvider extends JobProviderBase {
  /** Yields every matching job with all its details. See {@link JobSearch}. */
  search(query: SearchQuery, context: SearchContext): JobSearch<FullJob>;
  readonly fetchDetail?: never;
}

export interface TwoPhaseJobProvider extends JobProviderBase {
  /** Yields every matching job, possibly as a `listing`. See {@link JobSearch}. */
  search(query: SearchQuery, context: SearchContext): JobSearch;
  /**
   * Fetches one posting's details without needing a listing card (so callers can also run
   * `404`/`gone` checks on stored rows). Resolves `{ status: 'gone' }` only when the source
   * confirms the posting no longer exists (LinkedIn answers `404`); the orchestrator then sets
   * `JobOffer.unpublishedAt`. Rate limits, blocks and network failures throw a `JobProviderError`.
   *
   * A source's detail endpoint may omit fields that only exist on search listing cards (e.g.
   * LinkedIn's `published` date). Providers return `null` (or `[]`) for those fields instead of
   * caching listing state, and callers merge the result onto the listing or stored job with
   * `mergeJobDetail()` so existing listing-only fields are never wiped.
   */
  fetchDetail(externalId: string, context: SearchContext): Promise<JobDetailResult>;
}

/** Per-call context the orchestrator passes to a provider. */
export interface SearchContext {
  /** Aborted when the run is cancelled (shutdown, user stop). Providers stop promptly. */
  readonly signal: AbortSignal;
}

/**
 * The jobs of one search, as an async generator that **returns** a {@link SearchOutcome} once it
 * stops. A provider yields each job at most once per search, as soon as it has it, and then:
 *
 * - returns `SEARCH_COMPLETE` when it went through every result page;
 * - returns `searchStopped(reason)` when it stopped early on purpose (its request budget ran out),
 *   or throws a `JobProviderError` (rate limited, blocked, failed). Both mark the search partial.
 *
 * `for await` drops a generator's return value, so callers read searches with `consumeSearch()`,
 * which also turns errors into a partial outcome. A partial search must never be used to decide
 * that a job it did not yield is gone (see docs/job-providers.md).
 */
export type JobSearch<TJob extends NormalizedJob = NormalizedJob> = AsyncGenerator<
  TJob,
  SearchOutcome,
  undefined
>;

/** Why a search stopped before seeing every result. */
export type SearchStopReason =
  /** The provider's own request budget ran out (e.g. LinkedIn's page cap per run). */
  | 'budget'
  /** The source answered `429` or an equivalent. */
  | 'rate_limited'
  /** The source refused the requests (bot challenge, `403`, authwall). */
  | 'blocked'
  /** The caller aborted the run through `SearchContext.signal`. */
  | 'aborted'
  /** Anything else: network failure, unexpected response, provider bug. */
  | 'error';

export type SearchOutcome =
  | { readonly complete: true }
  | {
      readonly complete: false;
      readonly reason: SearchStopReason;
      /** What stopped it, when it was an error. */
      readonly error: Error | null;
    };

/** Outcome of a search that went through every result. */
export const SEARCH_COMPLETE: SearchOutcome = Object.freeze({ complete: true });

/** Outcome of a search that stopped early. */
export function searchStopped(reason: SearchStopReason, error: Error | null = null): SearchOutcome {
  return { complete: false, reason, error };
}

export type JobDetailResult =
  | { readonly status: 'found'; readonly job: FullJob }
  /** The source confirms the posting is gone. */
  | { readonly status: 'gone' };

export function isTwoPhaseProvider(provider: JobProvider): provider is TwoPhaseJobProvider {
  return typeof provider.fetchDetail === 'function';
}
