import { Injectable } from '@nestjs/common';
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
  type JobSearch,
  type SearchContext,
  type SinglePhaseJobProvider,
} from '../../providers/job-provider.js';
import { RegisterJobProvider } from '../../providers/register-job-provider.js';
import { normalizeGetOnBrdJob, searchResponseSchema } from './parser.js';

const source = jobSource('getonbrd');
export const GETONBRD_API = 'https://www.getonbrd.com/api/v0/search/jobs';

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
  constructor(private readonly http: HttpClient) {
    this.http.registerSource(source, { ...GETONBRD_SOURCE_POLICY, stopOn429: true });
  }
  async *search(
    query: SearchQuery,
    context: SearchContext,
    endpoint = GETONBRD_API,
  ): JobSearch<FullJob> {
    const seen = new Set<string>();
    for (const keyword of query.keywords) {
      let page = 1;
      for (;;) {
        context.signal.throwIfAborted();
        const url = new URL(endpoint);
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
        try {
          const response = await this.http.getJson(source, url, { signal: context.signal });
          const parsed = searchResponseSchema.parse(response.body);
          if (parsed.meta.page !== page) throw new Error('Unexpected page number');
          for (const raw of parsed.data) {
            context.signal.throwIfAborted();
            if (!seen.has(raw.id)) {
              const job = normalizeGetOnBrdJob(raw);
              seen.add(raw.id);
              yield job;
            }
          }
          if (page >= parsed.meta.total_pages) break;
          page += 1;
        } catch (error) {
          if (context.signal.aborted) throw context.signal.reason;
          if (error instanceof RateLimitedError)
            throw new JobProviderError(source, 'rate_limited', 'Rate limited', {
              cause: error,
              retryAfterMs: Math.max(0, error.retryAt.getTime() - Date.now()),
            });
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
      }
    }
    return SEARCH_COMPLETE;
  }
}
