// Outbound HTTP client shared by the job source providers: per-source rate limiting, retries with
// backoff, timeouts and an honest User-Agent. Import it from here, not from the files beside it.
export { type Clock, systemClock } from './clock.js';
export {
  HttpClientError,
  HttpStatusError,
  NetworkError,
  RateLimitedError,
  TimeoutError,
} from './errors.js';
export {
  HttpClient,
  type HttpClientConfig,
  type HttpClientDependencies,
  type HttpGetOptions,
  type HttpLogger,
  type HttpMethod,
  type HttpRequestOptions,
  type HttpResponse,
  type SourcePolicy,
  type SourcePolicyPreset,
} from './http-client.js';
export { httpClientConfigFromEnv } from './http-config.js';
export { HttpClientModule } from './http.module.js';
export type { RateLimit } from './rate-limiter.js';
export { MAX_RETRY_AFTER_MS } from './retry-after.js';
export { GETONBRD_SOURCE_POLICY, LINKEDIN_SOURCE_POLICY } from './source-presets.js';
export { defaultUserAgent } from './user-agent.js';

export {
  canonicalJobUrl,
  canonicalJobUrlKey,
  canonicalUrlVersionBounds,
  staleCanonicalUrlConditions,
  CANONICAL_URL_VERSION,
  CANONICAL_URL_NO_KEY,
  LISTING_PATH_SEGMENTS,
  TRACKING_QUERY_PARAMETERS,
  LISTING_IGNORED_QUERY_PARAMETERS,
  LISTING_FILTER_QUERY_PARAMETERS,
  LISTING_NOISE_ANCHORS,
} from './canonical-url.js';
export { trimAsciiWhitespace } from './ascii-whitespace.js';
