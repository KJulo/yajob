import { Inject, Injectable, Optional } from '@nestjs/common';
import { jobSource, type FullJob, type JobSourceMetadata, type SearchQuery } from '@yajob/shared';
import {
  GETONBRD_SOURCE_POLICY,
  HttpClient,
  HttpStatusError,
  NetworkError,
  RateLimitedError,
  TimeoutError,
} from '../../../../http/index.js';
import { JobProviderError } from '../../providers/job-provider.errors.js';
import {
  SEARCH_COMPLETE,
  searchStopped,
  type JobSearch,
  type SearchContext,
  type SinglePhaseJobProvider,
} from '../../providers/job-provider.js';
import { RegisterJobProvider } from '../../providers/register-job-provider.js';
import { normalizeGetOnBrdJob, searchResponseSchema } from './parser.js';

const source = jobSource('getonbrd');
export const GETONBRD_API = 'https://www.getonbrd.com/api/v0/search/jobs';
export const GETONBRD_ENDPOINT = Symbol('GETONBRD_ENDPOINT');
// A run has a fixed upper bound, including across keywords, even if the source keeps growing.
const MAX_PAGES_PER_SEARCH = 100;

@RegisterJobProvider()
@Injectable()
export class GetOnBrdProvider implements SinglePhaseJobProvider {
  readonly metadata: JobSourceMetadata = {
    source,
    displayName: 'Get on Board',
    url: 'https://www.getonbrd.com',
    restriction: null,
    serverFilters: [],
    staleAfterHours: 24,
  };
  constructor(
    private readonly http: HttpClient,
    @Optional() @Inject(GETONBRD_ENDPOINT) private readonly endpoint: string = GETONBRD_API,
  ) {
    this.http.registerSource(source, GETONBRD_SOURCE_POLICY);
  }
  async *search(query: SearchQuery, context: SearchContext): JobSearch<FullJob> {
    const keywords = query.keywords.map((keyword) => keyword.trim());
    if (keywords.length === 0 || keywords.some((keyword) => keyword.length === 0)) {
      throw new JobProviderError(source, 'fatal', 'Search requires non-empty keywords');
    }
    const seen = new Set<string>();
    let requests = 0;
    for (const keyword of new Set(keywords)) {
      let page = 1;
      for (;;) {
        context.signal.throwIfAborted();
        if (requests >= MAX_PAGES_PER_SEARCH) return searchStopped('budget');
        const url = new URL(this.endpoint);
        url.searchParams.set('query', keyword);
        url.searchParams.set('page', String(page));
        url.searchParams.set('per_page', '120');
        url.searchParams.set('lang', 'en');
        for (const expansion of [
          'company',
          'tags',
          'seniority',
          'modality',
          'location_cities',
          'location_regions',
          'location_tenants',
        ])
          url.searchParams.append('expand[]', expansion);
        let parsed: ReturnType<typeof searchResponseSchema.parse>;
        let jobs: FullJob[];
        try {
          requests += 1;
          const response = await this.http.getText(source, url, {
            signal: context.signal,
            headers: { accept: 'application/json' },
          });
          if (
            /cloudflare|cf-chl-|just a moment/i.test(response.body) &&
            /^\s*<!?\s*(?:doctype|html)/i.test(response.body)
          ) {
            throw new JobProviderError(source, 'blocked', 'Cloudflare challenge');
          }
          parsed = searchResponseSchema.parse(JSON.parse(response.body) as unknown);
          if (parsed.meta.page !== page) throw new Error('Unexpected page number');
          if (parsed.meta.total_pages === 0 && parsed.data.length > 0)
            throw new Error('Inconsistent page total');
          jobs = parsed.data.map(normalizeGetOnBrdJob);
        } catch (error) {
          if (context.signal.aborted) throw context.signal.reason;
          if (error instanceof JobProviderError) throw error;
          if (error instanceof RateLimitedError)
            throw new JobProviderError(source, 'rate_limited', 'Rate limited', {
              cause: error,
              retryAfterMs: Math.max(0, error.retryAt.getTime() - this.http.now()),
            });
          if (error instanceof HttpStatusError && error.status === 403)
            throw new JobProviderError(source, 'blocked', 'Access refused', { cause: error });
          if (
            error instanceof TimeoutError ||
            error instanceof NetworkError ||
            (error instanceof HttpStatusError && error.status >= 500)
          )
            throw new JobProviderError(source, 'transient', 'Request failed', { cause: error });
          throw new JobProviderError(source, 'fatal', 'Unexpected response from Get on Board', {
            cause: error,
          });
        }
        for (const job of jobs) {
          context.signal.throwIfAborted();
          if (!seen.has(job.externalId)) {
            seen.add(job.externalId);
            yield job;
          }
        }
        // Follow the latest reported total. Empty pages before that total are incomplete; an
        // out-of-range page after a shrinking total is complete through the latest last page.
        if (jobs.length === 0 && page <= parsed.meta.total_pages) return searchStopped('budget');
        if (page >= parsed.meta.total_pages) break;
        page += 1;
      }
    }
    return SEARCH_COMPLETE;
  }
}
