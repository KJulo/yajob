import { Injectable, Logger } from '@nestjs/common';
import {
  type JobSource,
  type NormalizedJob,
  NormalizedJobSchema,
  normalizeKeywords,
  type SearchQuery,
  type WorkMode,
  WorkModeSchema,
} from '@yajob/shared';

import { PrismaService, type ScrapeRunStatus } from '../../../database/index.js';
import { JobOfferStore } from '../deduplication/job-offer.store.js';
import {
  overlappingKeywords,
  tryValidateManagedSearchProfile,
  validateManagedSearchProfile,
} from '../profiles/search-profile.service.js';
import { consumeSearch } from '../providers/consume-search.js';
import {
  isTwoPhaseProvider,
  type JobProvider,
  type SearchContext,
  type SearchOutcome,
  searchStopped,
  type TwoPhaseJobProvider,
} from '../providers/job-provider.js';
import { JobProviderError } from '../providers/job-provider.errors.js';
import { JobProviderRegistry } from '../providers/job-provider.registry.js';
import { mergeJobDetail } from '../providers/merge-job-detail.js';
import { KeywordSchema as keyword, uniqueIgnoringCase } from '../shared/keyword.schema.js';
import { hasUnsafeTextChars, trimAsciiWhitespace } from '../shared/unsafe-chars.js';
import { createJobFilter, type JobFilter, type JobRejection } from './job-filter.js';
import { ScrapeRunLateStartError, ScrapeRunStore } from './scrape-run.store.js';
import {
  buildSearchQuery,
  InvalidSearchProfileError,
  type ParsedSearchProfile,
  parseSearchProfile,
  SearchProfileNotFoundError,
} from './search-profile.js';

export interface ScrapeOptions {
  /**
   * Source ids to run, in this order. Defaults to every enabled source (sorted by id). Unknown or
   * disabled sources are rejected before any run starts (`UnknownJobSourceError`,
   * `JobSourceDisabledError`), so a restricted source never runs by accident.
   */
  readonly sources?: readonly string[];
  readonly overrides?: {
    readonly includeKeywords?: readonly string[];
    readonly location?: string | null;
    readonly workModes?: readonly WorkMode[];
    readonly postedWithinDays?: number;
  };
  readonly fetchDetails?: boolean;
  /** Called with the exact profile and query before any source starts. */
  readonly onStart?: (
    query: SearchQuery,
    profile: ParsedSearchProfile,
    matchesSaved: boolean,
  ) => void;
  /** Cancels the scrape: the current source stops promptly and later sources do not start. */
  readonly signal?: AbortSignal;
}

/** What one source's run did. Mirrors the `ScrapeRun` row, plus counters that are not stored. */
export interface SourceRunResult {
  readonly source: JobSource;
  /** `ScrapeRun.id`, or `null` when the run could not even be recorded (database failure). */
  readonly runId: string | null;
  readonly status: ScrapeRunStatus;
  /** How the provider's search ended. */
  readonly outcome: SearchOutcome;
  /** Postings the source returned. */
  readonly found: number;
  /** Postings that passed the profile's filters. */
  readonly matched: number;
  /** Postings left out, by filter. */
  readonly rejected: Readonly<Record<JobRejection, number>>;
  /** Postings stored for the first time. */
  readonly inserted: number;
  /** Postings already stored and refreshed. */
  readonly updated: number;
  /** Matched stored postings duplicating another source, counted on every run that sees them. */
  readonly duplicates: number;
  /** `fetchDetail()` calls that answered (found or gone). */
  readonly detailsFetched: number;
  /** Stored postings the source confirmed as gone (`JobOffer.unpublishedAt` set). */
  readonly unpublished: number;
  /**
   * Yielded listings confirmed gone on this run or already unpublished within their 24-hour
   * cooldown (counts each yielded occurrence, like `found`, whereas `unrecheckedUnpublished`
   * counts distinct postings).
   */
  readonly gone: number;
  /** Distinct previously-unpublished postings past cooldown skipped when detail requests were disabled or stopped. */
  readonly unrecheckedUnpublished: number;
  /** Requests or postings that failed. */
  readonly errors: number;
  /** Summary of problems or early stops persisted to `ScrapeRun.errorMessage` (`null` on `succeeded` runs). */
  readonly errorMessage: string | null;
  /** Informational run note not persisted to `ScrapeRun.errorMessage` (for example, when detail fetching is disabled). */
  readonly note: string | null;
}

export interface ScrapeResult {
  /** The profile the scrape started from; `ScrapeRun` rows are attributed to it only when `matchesSaved` is true. */
  readonly searchProfileId: string;
  /** The query every provider received. */
  readonly query: SearchQuery;
  /** Whether accepted postings are linked to the saved profile. */
  readonly matchesSaved: boolean;
  /** One entry per source that started, in run order. */
  readonly runs: readonly SourceRunResult[];
}

/** Invalid run-only filter overrides. */
export class InvalidScrapeOverridesError extends Error {
  override readonly name = 'InvalidScrapeOverridesError';
}

/** Minimum time between definitive checks of an unpublished posting. */
const UNPUBLISHED_RECHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
/** Error messages kept in `ScrapeRun.errorMessage` before summarizing the rest as a count. */
const MAX_ERROR_MESSAGES = 5;
const MAX_ERROR_MESSAGE_LENGTH = 2000;
/** Maximum repair passes with non-retryable failures per process. */
const MAX_REPAIR_ATTEMPTS = 3;
/** Maximum repair passes with only retryable failures per process. */
const MAX_RETRYABLE_REPAIR_ATTEMPTS = 10;

/**
 * The scrape orchestrator. Given a search profile and the sources to use, it runs each source in
 * turn, recording one `ScrapeRun` per source:
 *
 * Before starting sources, repairs legacy groups linked to unpublished roots.
 * 1. opens the run (`running`);
 * 2. reads the provider's search with `consumeSearch()`; each normalized job is validated, goes
 *    through the profile's filters (keywords, work mode, location, age), gets its detail fetched
 *    when it is a two-phase listing not stored at full detail yet, and is persisted through
 *    `JobOfferStore` (within- and cross-source dedup) together with its `JobOfferMatch`;
 * 3. closes the run with its status and metrics (`found`, `inserted`, `updated`, `errors`).
 *
 * Failures are isolated: a failing job only counts as an error of its run, and a failing source
 * only fails its own run, so the other sources still run. A partial search only adds and refreshes
 * the jobs it yielded; nothing here ends a match or unpublishes a job the search did not return
 * (see docs/job-providers.md). The canonical row is the earliest live posting and can change when
 * a posting goes or comes back; ties are resolved deterministically by id.
 */
@Injectable()
export class ScrapeRunService {
  private readonly logger = new Logger(ScrapeRunService.name);
  private repairDone = false;
  private repairAttempts = 0;
  private retryableRepairAttempts = 0;
  private activeRepair: {
    promise: Promise<void>;
    readonly controller: AbortController;
    waiters: number;
  } | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: JobProviderRegistry,
    private readonly jobOffers: JobOfferStore,
    private readonly runs: ScrapeRunStore,
  ) {}

  /** Resolve the normalized profile and query used by a scrape. */
  async resolveQuery(
    searchProfileId: string,
    overrides: ScrapeOptions['overrides'] = {},
  ): Promise<{ profile: ParsedSearchProfile; query: SearchQuery; matchesSaved: boolean }> {
    const row = await this.prisma.searchProfile.findUnique({ where: { id: searchProfileId } });
    if (row === null) throw new SearchProfileNotFoundError(searchProfileId);
    const rawStored = parseSearchProfile(row);
    let includeKeywords = overrides.includeKeywords
      ?.map((word) => trimAsciiWhitespace(word))
      .filter(Boolean);
    if (includeKeywords?.length === 0) {
      throw new InvalidScrapeOverridesError('Include overrides need at least one keyword.');
    }
    if (includeKeywords !== undefined) {
      const parsed = includeKeywords.map((word) => keyword.safeParse(word));
      const invalid = parsed.find((result) => !result.success);
      if (invalid !== undefined)
        throw new InvalidScrapeOverridesError(
          invalid.error.issues[0]?.message ?? 'Invalid keyword.',
        );
      includeKeywords = uniqueIgnoringCase(includeKeywords.map((word) => word.trim()));
    }
    if (
      overrides.postedWithinDays !== undefined &&
      (!Number.isSafeInteger(overrides.postedWithinDays) || overrides.postedWithinDays <= 0)
    )
      throw new InvalidScrapeOverridesError('postedWithinDays must be a positive integer.');
    if (
      overrides.location !== undefined &&
      overrides.location !== null &&
      hasUnsafeTextChars(trimAsciiWhitespace(overrides.location))
    )
      throw new InvalidScrapeOverridesError(
        'The location cannot contain invisible or control characters.',
      );
    const location = overrides.location?.trim();
    if (location !== undefined && location !== '' && normalizeKeywords(location) === '')
      throw new InvalidScrapeOverridesError(`Location "${location}" has no letters or digits.`);
    let workModes: WorkMode[] | undefined;
    if (overrides.workModes !== undefined) {
      workModes = [];
      for (const mode of overrides.workModes) {
        const parsed = WorkModeSchema.safeParse(mode);
        if (!parsed.success)
          throw new InvalidScrapeOverridesError(
            `Unknown work mode "${mode}". Use: ${WorkModeSchema.options.join(', ')}.`,
          );
        if (!workModes.includes(parsed.data)) workModes.push(parsed.data);
      }
    }
    const effective = validateManagedSearchProfile({
      ...rawStored,
      ...(includeKeywords !== undefined && { includeKeywords }),
      ...(overrides.location !== undefined && {
        location: location === '' ? null : (location ?? null),
      }),
      ...(workModes !== undefined && { workModes }),
    });
    if (includeKeywords !== undefined) {
      const both = overlappingKeywords(effective.includeKeywords, effective.excludeKeywords);
      if (both.length > 0)
        throw new InvalidScrapeOverridesError(
          `A keyword cannot be both searched for and excluded: ${both.join(', ')}.`,
        );
    }
    const stored = tryValidateManagedSearchProfile(rawStored);
    const matchesSaved = stored !== null && sameProfileCriteria(stored, effective);
    const profile = matchesSaved ? stored : effective;
    let query: SearchQuery;
    try {
      query = buildSearchQuery(profile, overrides.postedWithinDays ?? null);
    } catch (error) {
      if (
        includeKeywords !== undefined &&
        !matchesSaved &&
        error instanceof InvalidSearchProfileError
      ) {
        throw new InvalidScrapeOverridesError(
          'Include overrides did not produce any searchable keywords.',
        );
      }
      throw error;
    }
    return {
      profile,
      query,
      matchesSaved,
    };
  }

  async scrape(searchProfileId: string, options: ScrapeOptions = {}): Promise<ScrapeResult> {
    const { profile, query, matchesSaved } = await this.resolveQuery(
      searchProfileId,
      options.overrides,
    );
    const providers =
      options.sources === undefined
        ? this.registry.enabledProviders()
        : [...new Set(options.sources)].map((source) => this.registry.resolve(source));
    const signal = options.signal ?? new AbortController().signal;
    options.onStart?.(query, profile, matchesSaved);

    if (!signal.aborted) {
      try {
        await this.runs.recoverStale();
      } catch (error) {
        this.logger.warn(`Could not recover stale scrape runs: ${messageOf(error)}`);
      }
    }
    await this.ensureRepaired(signal);

    const results: SourceRunResult[] = [];
    for (const provider of providers) {
      if (signal.aborted) {
        break;
      }
      results.push(
        await this.runSourceSafely(
          provider,
          profile,
          query,
          signal,
          options.fetchDetails ?? true,
          matchesSaved,
        ),
      );
    }
    return { searchProfileId: profile.id, query, runs: results, matchesSaved };
  }

  async failInterrupted(): Promise<void> {
    await this.runs.failInterrupted();
  }

  private async ensureRepaired(signal: AbortSignal): Promise<void> {
    while (!signal.aborted && !this.repairDone) {
      let repair = this.activeRepair;
      if (repair?.controller.signal.aborted === true) {
        await waitForSettlementOrAbort(repair.promise, signal);
        continue;
      }

      const isStarter = repair === null;
      if (repair === null) {
        repair = {
          controller: new AbortController(),
          waiters: 0,
          promise: Promise.resolve(),
        };
        this.activeRepair = repair;
      }

      const current = repair;
      current.waiters += 1;
      let released = false;
      let leaveEarly!: () => void;
      const wait = new Promise<void>((resolve) => {
        leaveEarly = resolve;
      });
      const onAbort = (): void => {
        if (released) return;
        released = true;
        current.waiters -= 1;
        if (current.waiters === 0) {
          current.controller.abort();
          // Wait for the transaction to unwind before the last caller can close Prisma.
          return;
        }
        leaveEarly();
      };
      signal.addEventListener('abort', onAbort, { once: true });

      if (isStarter) {
        current.promise = this.runRepair(current.controller.signal).finally(() => {
          if (this.activeRepair === current) {
            this.activeRepair = null;
          }
        });
      }

      void current.promise.finally(() => {
        signal.removeEventListener('abort', onAbort);
        if (!released) {
          released = true;
          current.waiters -= 1;
        }
        leaveEarly();
      });

      await wait;
      return;
    }
  }

  private async runRepair(signal: AbortSignal): Promise<void> {
    try {
      const { repaired, failed, queryFailures, groupsSkipped, retryableOnly, stoppedEarly } =
        await this.jobOffers.repairUnpublishedRoots(signal);
      const message = `Repaired ${String(repaired)} duplicate groups with unpublished roots, ${String(failed)} group repairs and ${String(queryFailures)} queries failed (${String(groupsSkipped)} groups skipped due to failed live-group queries)${stoppedEarly ? '; pass stopped early; remaining groups not attempted' : ''}`;
      if (failed > 0 || queryFailures > 0) this.logger.warn(message);
      else if (repaired > 0) this.logger.log(message);
      if (signal.aborted) return;
      if (repaired > 0) this.retryableRepairAttempts = 0;
      if (!stoppedEarly && failed === 0 && groupsSkipped === 0) {
        this.repairDone = true;
        return;
      }
      this.recordRepairAttempt(retryableOnly);
    } catch (error) {
      this.logger.warn(`Could not repair duplicate groups: ${messageOf(error)}`);
      if (!signal.aborted) {
        this.recordRepairAttempt();
      }
    }
  }

  private recordRepairAttempt(retryableOnly = false): void {
    const attempts = retryableOnly ? ++this.retryableRepairAttempts : ++this.repairAttempts;
    const limit = retryableOnly ? MAX_RETRYABLE_REPAIR_ATTEMPTS : MAX_REPAIR_ATTEMPTS;
    if (attempts >= limit) {
      this.repairDone = true;
      this.logger.warn(
        `Stopping duplicate group repair after ${String(this.repairAttempts)} non-retryable and ${String(this.retryableRepairAttempts)} retryable failed passes since the last pass that repaired a group; remaining groups wait for the next process start`,
      );
    }
  }

  /** Runs one source; anything unexpected (even a database failure) stays within its result. */
  private async runSourceSafely(
    provider: JobProvider,
    profile: ParsedSearchProfile,
    query: SearchQuery,
    signal: AbortSignal,
    fetchDetails: boolean,
    matchesSaved: boolean,
  ): Promise<SourceRunResult> {
    const { source } = provider.metadata;
    let runId: string | null = null;
    const tally = new RunTally();
    try {
      const startedAt = new Date();
      runId = await this.runs.start(source, matchesSaved ? profile.id : null, startedAt);
      return await this.runSource(
        provider,
        profile,
        query,
        signal,
        runId,
        startedAt,
        tally,
        fetchDetails,
        matchesSaved,
      );
    } catch (error) {
      const lateStart = error instanceof ScrapeRunLateStartError;
      if (lateStart) {
        tally.error('Interrupted (forced exit): source did not start');
        this.logger.warn(`Scrape run of "${source}" did not start: ${messageOf(error)}`);
      } else {
        tally.error(`Run failed: ${messageOf(error)}`);
        this.logger.error(`Scrape run of "${source}" failed: ${messageOf(error)}`);
      }
      const outcome = searchStopped(lateStart ? 'aborted' : 'error', toError(error));
      const result = tally.result(source, runId, outcome, 'failed');
      if (runId !== null) {
        await this.finishQuietly(result, new Date());
      }
      return result;
    }
  }

  private async runSource(
    provider: JobProvider,
    profile: ParsedSearchProfile,
    query: SearchQuery,
    signal: AbortSignal,
    runId: string,
    startedAt: Date,
    tally: RunTally,
    fetchDetails: boolean,
    matchesSaved: boolean,
  ): Promise<SourceRunResult> {
    const { source, serverFilters } = provider.metadata;
    const context: SearchContext = { signal };
    const job = new JobPipeline({
      source,
      profileId: profile.id,
      filter: createJobFilter(profile, query, serverFilters),
      detailProvider: isTwoPhaseProvider(provider) ? provider : null,
      fetchDetails,
      matchesSaved,
      context,
      seenAt: startedAt,
      jobOffers: this.jobOffers,
      runs: this.runs,
      tally,
    });

    let outcome: SearchOutcome;
    try {
      outcome = await consumeSearch(
        provider.search(query, context),
        (found) => job.handle(found),
        signal,
      );
    } catch (error) {
      // `search()` threw before returning its generator, or the pipeline rethrew an abort.
      outcome = searchStopped(signal.aborted ? 'aborted' : 'error', toError(error));
    }

    if (!outcome.complete) {
      if (outcome.reason === 'budget') {
        tally.recordErrorMessage('Stopped early: the source request budget ran out.');
      } else {
        tally.error(
          `Search stopped (${outcome.reason})${outcome.error === null ? '' : `: ${outcome.error.message}`}`,
        );
      }
    }

    const result = tally.result(source, runId, outcome, runStatus(outcome, tally));
    await this.finishQuietly(result, new Date());
    this.logger.log(
      `Scrape run of "${source}" for profile "${profile.name}": ${result.status}, found ${String(result.found)}, matched ${String(result.matched)}, inserted ${String(result.inserted)}, updated ${String(result.updated)}, errors ${String(result.errors)}`,
    );
    if (result.note !== null) {
      this.logger.log(`Scrape run of "${source}" for profile "${profile.name}": ${result.note}`);
    }
    return result;
  }

  private async finishQuietly(result: SourceRunResult, finishedAt: Date): Promise<void> {
    if (result.runId === null) {
      return;
    }
    try {
      await this.runs.finish(
        result.runId,
        {
          status: result.status,
          found: result.found,
          inserted: result.inserted,
          updated: result.updated,
          gone: result.gone,
          errors: result.errors,
          errorMessage: result.errorMessage,
        },
        finishedAt,
      );
    } catch (error) {
      this.logger.error(
        `Could not close scrape run ${result.runId} of "${result.source}": ${messageOf(error)}`,
      );
    }
  }
}

/**
 * `succeeded` when the search was complete and nothing failed, `failed` when the search failed
 * before returning any job, `partial` otherwise (cut short, or some jobs or requests failed).
 */
function runStatus(outcome: SearchOutcome, tally: RunTally): ScrapeRunStatus {
  if (outcome.complete) {
    return tally.errors === 0 ? 'succeeded' : 'partial';
  }
  if (outcome.reason !== 'budget' && tally.found === 0) {
    return 'failed';
  }
  return 'partial';
}

interface JobPipelineOptions {
  readonly source: JobSource;
  readonly profileId: string;
  readonly filter: JobFilter;
  readonly detailProvider: TwoPhaseJobProvider | null;
  readonly fetchDetails: boolean;
  readonly matchesSaved: boolean;
  readonly context: SearchContext;
  readonly seenAt: Date;
  readonly jobOffers: JobOfferStore;
  readonly runs: ScrapeRunStore;
  readonly tally: RunTally;
}

/** What happens to each job one source's search yields: validate → filter → detail → persist. */
class JobPipeline {
  private readonly detailProvider: TwoPhaseJobProvider | null;
  private detailRequestsStopped: boolean;

  constructor(private readonly options: JobPipelineOptions) {
    this.detailProvider = options.detailProvider;
    this.detailRequestsStopped = !options.fetchDetails;
    options.tally.detailsDisabled = !options.fetchDetails;
  }

  async handle(job: NormalizedJob): Promise<void> {
    const { tally } = this.options;
    tally.found += 1;

    const listing = this.validate(job, 'search result');
    if (listing === null) {
      return;
    }
    let current: NormalizedJob = listing;
    const needsDetail = current.detailLevel === 'listing' && this.detailProvider !== null;
    let filtered = this.options.filter(current, needsDetail);
    if (!filtered.accepted) {
      tally.rejected[filtered.reason] += 1;
      return;
    }

    if (needsDetail) {
      let detailed: { job: NormalizedJob; stored: boolean } | 'gone' | 'unknown';
      try {
        detailed = await this.withDetail(current, this.detailProvider);
      } catch (error) {
        if (this.options.context.signal.aborted) throw error;
        tally.error(`Could not store or read ${describe(current)}: ${messageOf(error)}`);
        return;
      }
      if (detailed === 'gone') {
        tally.gone += 1;
        return;
      }
      if (detailed === 'unknown') return;
      current = detailed.job;
      filtered = this.options.filter(current);
      if (!filtered.accepted) {
        tally.rejected[filtered.reason] += 1;
        // Keep fetched detail for later runs and other profiles, without creating a match.
        if (current.detailLevel === 'full' || detailed.stored) {
          try {
            const { status } = await this.options.jobOffers.upsert(current, this.options.seenAt);
            tally[status] += 1;
          } catch (error) {
            tally.error(`Could not store ${describe(current)}: ${messageOf(error)}`);
          }
        }
        return;
      }
    }

    tally.matched += 1;
    try {
      const { status, jobOffer } = await this.options.jobOffers.upsert(
        current,
        this.options.seenAt,
      );
      tally[status] += 1;
      if (this.options.matchesSaved)
        await this.options.runs.upsertMatch(
          jobOffer.id,
          this.options.profileId,
          filtered.match,
          this.options.seenAt,
        );
      if (jobOffer.duplicateOfId !== null) tally.duplicates += 1;
    } catch (error) {
      tally.error(`Could not store ${describe(current)}: ${messageOf(error)}`);
    }
  }

  /** Uses cached detail for published rows, and rechecks unpublished rows after a cooldown.
   * When detail requests are disabled (`fetchDetails: false`) or stopped after a rate limit/block,
   * stored detail is still applied and removals stay `gone` during the cooldown. Fetch failures leave
   * unpublished rows untouched and return `unknown`. */
  private async withDetail(
    listing: NormalizedJob,
    provider: TwoPhaseJobProvider,
  ): Promise<{ job: NormalizedJob; stored: boolean } | 'gone' | 'unknown'> {
    const { tally, context, jobOffers, seenAt } = this.options;
    const stored = await jobOffers.findDetailState(listing.source, listing.externalId);
    const unpublished = stored?.unpublishedAt != null;
    const fallback = { job: listing, stored: stored !== null };
    if (
      stored?.unpublishedAt != null &&
      seenAt.getTime() - (stored.unpublishedCheckedAt ?? stored.unpublishedAt).getTime() <
        UNPUBLISHED_RECHECK_INTERVAL_MS
    ) {
      return 'gone';
    }
    if (!unpublished && stored?.detailFetchedAt != null) {
      return {
        stored: true,
        job: {
          ...listing,
          description:
            stored.description === null
              ? listing.description
              : { html: stored.description, text: null },
          tags:
            listing.tags.length > 0
              ? listing.tags
              : Array.isArray(stored.tags)
                ? stored.tags.filter((tag): tag is string => typeof tag === 'string')
                : [],
          workMode: listing.workMode ?? stored.workMode,
          locationRaw: listing.locationRaw ?? stored.locationRaw,
          locations: listing.locations.length > 0 ? listing.locations : stored.locations,
        },
      };
    }
    if (this.detailRequestsStopped) {
      if (!unpublished) return fallback;
      tally.unrecheckedUnpublished.add(listing.externalId);
      return 'unknown';
    }
    let result: Awaited<ReturnType<TwoPhaseJobProvider['fetchDetail']>>;
    try {
      result = await provider.fetchDetail(listing.externalId, context);
    } catch (error) {
      if (context.signal.aborted) throw error;
      tally.error(`Could not fetch the detail of ${describe(listing)}: ${messageOf(error)}`);
      if (
        error instanceof JobProviderError &&
        (error.kind === 'rate_limited' || error.kind === 'blocked')
      ) {
        this.detailRequestsStopped = true;
        tally.recordErrorMessage(`Detail fetches stopped for the rest of the run (${error.kind}).`);
      }
      return unpublished ? 'unknown' : fallback;
    }
    tally.detailsFetched += 1;
    if (result.status === 'gone') {
      if (stored === null) {
        const { status, changed } = await jobOffers.insertUnpublished(listing, seenAt);
        tally[status] += 1;
        if (changed) tally.unpublished += 1;
      } else if (await jobOffers.markUnpublished(listing.source, listing.externalId, seenAt)) {
        tally.unpublished += 1;
      }
      return 'gone';
    }
    const detail = this.validate(result.job, 'detail');
    if (detail === null) return unpublished ? 'unknown' : fallback;
    if (detail.detailLevel !== 'full') {
      tally.error(`Invalid detail ${describe(listing)}: fetchDetail() returned a listing.`);
      return unpublished ? 'unknown' : fallback;
    }
    return {
      job: mergeJobDetail(listing, { ...detail, detailLevel: 'full' }),
      stored: stored !== null,
    };
  }

  /** A job that breaks the contract counts as an error of the run instead of reaching the database. */
  private validate(job: NormalizedJob, what: string): NormalizedJob | null {
    const parsed = NormalizedJobSchema.safeParse(job);
    if (!parsed.success) {
      this.options.tally.error(
        `Invalid ${what} ${describe(job)}: ${parsed.error.issues.map((issue) => `${issue.path.join('.') || '(root)'} ${issue.message}`).join(', ')}`,
      );
      return null;
    }
    if (parsed.data.source !== this.options.source) {
      this.options.tally.error(
        `Invalid ${what} ${describe(job)}: it belongs to another source than "${this.options.source}".`,
      );
      return null;
    }
    return parsed.data;
  }
}

/** Counters of one source's run. */
class RunTally {
  found = 0;
  matched = 0;
  inserted = 0;
  updated = 0;
  duplicates = 0;
  detailsFetched = 0;
  unpublished = 0;
  gone = 0;
  errors = 0;
  readonly unrecheckedUnpublished = new Set<string>();
  detailsDisabled = false;
  readonly rejected: Record<JobRejection, number> = {
    keywords: 0,
    work_mode: 0,
    location: 0,
    posted_within: 0,
  };
  private readonly messages: string[] = [];
  private omitted = 0;

  /** Counts a failure and keeps its message. */
  error(message: string): void {
    this.errors += 1;
    this.recordErrorMessage(message);
  }

  /** Keeps a message for `errorMessage` without counting a failure (for example a budget stop). */
  recordErrorMessage(message: string): void {
    if (this.messages.length < MAX_ERROR_MESSAGES) {
      this.messages.push(message);
    } else {
      this.omitted += 1;
    }
  }

  result(
    source: JobSource,
    runId: string | null,
    outcome: SearchOutcome,
    status: ScrapeRunStatus,
  ): SourceRunResult {
    return {
      source,
      runId,
      status,
      outcome,
      found: this.found,
      matched: this.matched,
      rejected: { ...this.rejected },
      inserted: this.inserted,
      updated: this.updated,
      duplicates: this.duplicates,
      detailsFetched: this.detailsFetched,
      unpublished: this.unpublished,
      gone: this.gone,
      unrecheckedUnpublished: this.unrecheckedUnpublished.size,
      errors: this.errors,
      errorMessage: status === 'succeeded' ? null : this.errorMessage(),
      note: this.noteMessage(),
    };
  }

  private errorMessage(): string | null {
    const recheckNote =
      !this.detailsDisabled && this.unrecheckedUnpublished.size > 0
        ? formatUnrecheckedUnpublished(
            this.unrecheckedUnpublished.size,
            'try again later after the rate limit or block',
          )
        : '';
    if (this.messages.length === 0 && !recheckNote) {
      return null;
    }
    const more = this.omitted > 0 ? ` (and ${String(this.omitted)} more)` : '';
    const message = [recheckNote, `${this.messages.join('; ')}${more}`].filter(Boolean).join('; ');
    return message.length > MAX_ERROR_MESSAGE_LENGTH
      ? `${message.slice(0, MAX_ERROR_MESSAGE_LENGTH - 1)}…`
      : message;
  }

  private noteMessage(): string | null {
    if (!this.detailsDisabled || this.unrecheckedUnpublished.size === 0) {
      return null;
    }
    return formatUnrecheckedUnpublished(
      this.unrecheckedUnpublished.size,
      'detail fetching is disabled',
    );
  }
}

function formatUnrecheckedUnpublished(count: number, reason: string): string {
  return `${String(count)} previously-unpublished ${count === 1 ? 'posting' : 'postings'} could not be rechecked; ${reason}.`;
}

function sameProfileCriteria(stored: ParsedSearchProfile, effective: ParsedSearchProfile): boolean {
  return (
    sameSet(
      stored.includeKeywords.map(normalizeKeywords),
      effective.includeKeywords.map(normalizeKeywords),
    ) &&
    sameLocation(stored.location, effective.location) &&
    sameSet(stored.workModes, effective.workModes)
  );
}

function sameLocation(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return a === b;
  const normalizedA = normalizeKeywords(a);
  const normalizedB = normalizeKeywords(b);
  return normalizedA !== '' || normalizedB !== '' ? normalizedA === normalizedB : a === b;
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  const left = new Set(a);
  const right = new Set(b);
  return left.size === right.size && [...left].every((item) => right.has(item));
}

function describe(job: Pick<NormalizedJob, 'source' | 'externalId'>): string {
  return `${job.source}:${job.externalId}`;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function waitForSettlementOrAbort(promise: Promise<void>, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const onAbort = (): void => {
      resolve();
    };
    signal.addEventListener('abort', onAbort, { once: true });
    void promise.finally(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    });
  });
}
