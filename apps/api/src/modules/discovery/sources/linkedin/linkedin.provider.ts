import { Inject, Injectable, Optional } from '@nestjs/common';
import type { JobSourceMetadata, SearchQuery } from '@yajob/shared';

import {
  type Clock,
  HttpClient,
  HttpStatusError,
  NetworkError,
  RateLimitedError,
  systemClock,
  TimeoutError,
} from '../../../../http/index.js';
import {
  type JobDetailResult,
  type JobSearch,
  SEARCH_COMPLETE,
  type SearchContext,
  searchStopped,
  type TwoPhaseJobProvider,
} from '../../providers/job-provider.js';
import { JobProviderError } from '../../providers/job-provider.errors.js';
import { RegisterJobProvider } from '../../providers/register-job-provider.js';
import {
  isLinkedInAuthwallHtml,
  isLinkedInAuthwallUrl,
  LINKEDIN_SOURCE,
  LinkedInDetailParseError,
  parseLinkedInDetail,
  parseLinkedInListing,
} from './linkedin.parser.js';

export const LINKEDIN_BASE_URL = 'https://www.linkedin.com';
/** LinkedIn's guest search endpoint returns 10 job cards per page (docs/sources/linkedin.md). */
export const LINKEDIN_PAGE_SIZE = 10;
export const DEFAULT_LINKEDIN_MAX_PAGES = 10;

const SECONDS_PER_DAY = 86_400;
const NUMERIC_JOB_ID = /^\d+$/;
const LISTING_PATH = '/jobs-guest/jobs/api/seeMoreJobPostings/search';
const DETAIL_PATH_PREFIX = '/jobs-guest/jobs/api/jobPosting/';
const ACCEPT_LANGUAGE_HEADERS = { 'Accept-Language': 'en-US,en;q=0.9' } as const;

export const LINKEDIN_RESTRICTION_NOTICE =
  "LinkedIn's User Agreement and robots.txt prohibit automated access. Enabling this source breaches LinkedIn's terms and may result in your IP address or LinkedIn account being blocked. You are responsible for enabling and using it.";

export const LINKEDIN_PROVIDER_OPTIONS = Symbol('LINKEDIN_PROVIDER_OPTIONS');

export interface LinkedInProviderOptions {
  /** Base URL for LinkedIn guest endpoints. Defaults to `https://www.linkedin.com`. */
  readonly baseUrl?: string;
  /** Maximum listing pages (10 cards each) per search run before stopping with `budget`. */
  readonly maxPages?: number;
  /**
   * Expose `fetchDetail(externalId, context)` for full job details. Disabled by default because
   * each detail fetch is an extra request paced at ≥ 30 s.
   */
  readonly fetchDetail?: boolean;
  /** Clock used to compute `retryAfterMs` from `RateLimitedError.retryAt`. Defaults to system clock. */
  readonly clock?: Clock;
}

/**
 * Opt-in restricted job provider for LinkedIn's public `jobs-guest` HTML endpoints
 * (see `docs/sources/linkedin.md`).
 *
 * - Disabled unless `ENABLED_JOB_SOURCES` names `linkedin`.
 * - Stateless: no credentials, cookies, browser impersonation or evasion.
 * - `search()` yields `listing` jobs, stepping `start` by 10 until a page has fewer than 10 cards,
 *   LinkedIn answers `400`, or `maxPages` is reached.
 * - `fetchDetail()` is only attached when `fetchDetail: true` (`LINKEDIN_FETCH_DETAIL=true`), so
 *   `isTwoPhaseProvider(provider)` is `false` by default and callers never make unrequested detail
 *   calls.
 */
@RegisterJobProvider()
@Injectable()
export class LinkedInProvider implements Pick<TwoPhaseJobProvider, 'metadata' | 'search'> {
  readonly metadata: JobSourceMetadata = {
    source: LINKEDIN_SOURCE,
    displayName: 'LinkedIn',
    url: 'https://www.linkedin.com/jobs',
    restriction: { notice: LINKEDIN_RESTRICTION_NOTICE },
    serverFilters: ['location', 'postedWithin'],
    staleAfterHours: null,
  };

  readonly fetchDetail?: (externalId: string, context: SearchContext) => Promise<JobDetailResult>;

  private readonly baseUrl: string;
  private readonly maxPages: number;
  private readonly clock: Clock;

  constructor(
    private readonly http: HttpClient,
    @Optional() @Inject(LINKEDIN_PROVIDER_OPTIONS) options: LinkedInProviderOptions = {},
  ) {
    this.baseUrl = (options.baseUrl ?? LINKEDIN_BASE_URL).replace(/\/+$/, '');
    this.maxPages = options.maxPages ?? DEFAULT_LINKEDIN_MAX_PAGES;
    this.clock = options.clock ?? systemClock;
    if (options.fetchDetail === true) {
      this.fetchDetail = (externalId, context) => this.loadDetail(externalId, context);
    }
  }

  async *search(query: SearchQuery, context: SearchContext): JobSearch {
    const seenIds = new Set<string>();
    let pagesFetched = 0;

    for (const [keywordIndex, keyword] of query.keywords.entries()) {
      for (let start = 0; ; start += LINKEDIN_PAGE_SIZE) {
        context.signal.throwIfAborted();
        if (pagesFetched >= this.maxPages) {
          return searchStopped('budget');
        }

        const url = this.buildListingUrl(keyword, query, start);
        let response: Awaited<ReturnType<HttpClient['getText']>>;
        try {
          response = await this.http.getText(LINKEDIN_SOURCE, url, {
            headers: ACCEPT_LANGUAGE_HEADERS,
            signal: context.signal,
          });
        } catch (error) {
          // LinkedIn returns HTTP 400 when `start` is past the end of the result set.
          if (error instanceof HttpStatusError && error.status === 400) {
            pagesFetched += 1;
            break;
          }
          throw this.mapRequestError(error, context.signal);
        }

        pagesFetched += 1;

        if (isLinkedInAuthwallUrl(response.url)) {
          throw new JobProviderError(
            LINKEDIN_SOURCE,
            'blocked',
            'LinkedIn redirected the listing request to an authwall or login page.',
          );
        }

        const { jobs, cardCount } = parseLinkedInListing(response.body);
        if (cardCount === 0 && isLinkedInAuthwallHtml(response.body)) {
          throw new JobProviderError(
            LINKEDIN_SOURCE,
            'blocked',
            'LinkedIn returned an authwall or login page instead of job listings.',
          );
        }

        for (const job of jobs) {
          context.signal.throwIfAborted();
          if (seenIds.has(job.externalId)) continue;
          seenIds.add(job.externalId);
          yield job;
        }

        if (cardCount < LINKEDIN_PAGE_SIZE) {
          break;
        }

        // We got a full page (10 cards), so more results may exist at `start + 10`.
        if (pagesFetched >= this.maxPages) {
          return searchStopped('budget');
        }
      }

      const hasMoreKeywords = keywordIndex < query.keywords.length - 1;
      if (hasMoreKeywords && pagesFetched >= this.maxPages) {
        return searchStopped('budget');
      }
    }

    return SEARCH_COMPLETE;
  }

  private async loadDetail(externalId: string, context: SearchContext): Promise<JobDetailResult> {
    context.signal.throwIfAborted();
    if (!NUMERIC_JOB_ID.test(externalId)) {
      throw new JobProviderError(
        LINKEDIN_SOURCE,
        'fatal',
        `Invalid LinkedIn job id ${JSON.stringify(externalId)}: expected a numeric string.`,
      );
    }

    const url = new URL(`${DETAIL_PATH_PREFIX}${externalId}`, this.baseUrl);
    let response: Awaited<ReturnType<HttpClient['getText']>>;
    try {
      response = await this.http.getText(LINKEDIN_SOURCE, url, {
        headers: ACCEPT_LANGUAGE_HEADERS,
        signal: context.signal,
      });
    } catch (error) {
      if (error instanceof HttpStatusError && error.status === 404) {
        return { status: 'gone' };
      }
      throw this.mapRequestError(error, context.signal);
    }

    if (isLinkedInAuthwallUrl(response.url)) {
      throw new JobProviderError(
        LINKEDIN_SOURCE,
        'blocked',
        'LinkedIn redirected the detail request to an authwall or login page.',
      );
    }

    try {
      const job = parseLinkedInDetail(response.body, externalId);
      return { status: 'found', job };
    } catch (error) {
      if (error instanceof LinkedInDetailParseError) {
        if (isLinkedInAuthwallHtml(response.body)) {
          throw new JobProviderError(
            LINKEDIN_SOURCE,
            'blocked',
            'LinkedIn returned an authwall or login page instead of job details.',
            { cause: error },
          );
        }
        throw new JobProviderError(LINKEDIN_SOURCE, 'fatal', error.message, { cause: error });
      }
      throw error;
    }
  }

  private buildListingUrl(keyword: string, query: SearchQuery, start: number): URL {
    const url = new URL(LISTING_PATH, this.baseUrl);
    url.searchParams.set('keywords', keyword);
    if (query.location !== null) {
      url.searchParams.set('location', query.location);
    }
    if (query.postedWithinDays !== null) {
      url.searchParams.set('f_TPR', `r${String(query.postedWithinDays * SECONDS_PER_DAY)}`);
    }
    url.searchParams.set('start', String(start));
    return url;
  }

  private mapRequestError(error: unknown, signal: AbortSignal): unknown {
    if (
      (signal.aborted && error === signal.reason) ||
      (error instanceof Error && error.name === 'AbortError')
    ) {
      return error;
    }
    if (error instanceof RateLimitedError) {
      const retryAfterMs = Math.max(0, error.retryAt.getTime() - this.clock.now());
      return new JobProviderError(LINKEDIN_SOURCE, 'rate_limited', error.message, {
        retryAfterMs,
        cause: error,
      });
    }
    if (error instanceof HttpStatusError) {
      if (error.status === 999 || error.status === 403 || error.status === 401) {
        return new JobProviderError(
          LINKEDIN_SOURCE,
          'blocked',
          `LinkedIn blocked the request (HTTP ${String(error.status)}).`,
          { cause: error },
        );
      }
      if (error.status >= 500) {
        return new JobProviderError(LINKEDIN_SOURCE, 'transient', error.message, { cause: error });
      }
      return new JobProviderError(LINKEDIN_SOURCE, 'fatal', error.message, { cause: error });
    }
    if (error instanceof TimeoutError || error instanceof NetworkError) {
      return new JobProviderError(LINKEDIN_SOURCE, 'transient', error.message, { cause: error });
    }
    return new JobProviderError(
      LINKEDIN_SOURCE,
      'fatal',
      error instanceof Error ? error.message : String(error),
      { cause: error },
    );
  }
}
