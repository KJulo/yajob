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
} from './http-client.js';
export { httpClientConfigFromEnv } from './http-config.js';
export { HttpClientModule } from './http.module.js';
export type { RateLimit } from './rate-limiter.js';
export { defaultUserAgent } from './user-agent.js';
