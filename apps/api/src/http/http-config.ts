import type { Env } from '../config/env.js';
import type { HttpClientConfig } from './http-client.js';
import { defaultUserAgent } from './user-agent.js';

/** Reads one validated environment variable, e.g. through `ConfigService.get`. */
export type EnvReader = <K extends keyof Env>(key: K) => Env[K];

/** Builds the HTTP client's configuration from the validated environment. */
export function httpClientConfigFromEnv(read: EnvReader): HttpClientConfig {
  return {
    userAgent: read('HTTP_USER_AGENT') ?? defaultUserAgent(),
    timeoutMs: read('HTTP_TIMEOUT_MS'),
    maxAttempts: read('HTTP_MAX_ATTEMPTS'),
    retryBaseDelayMs: read('HTTP_RETRY_BASE_DELAY_MS'),
    retryMaxDelayMs: read('HTTP_RETRY_MAX_DELAY_MS'),
    retryStatuses: read('HTTP_RETRY_STATUSES'),
    maxRateLimitRetries: read('HTTP_MAX_RATE_LIMIT_RETRIES'),
    defaultSource: {
      minIntervalMs: read('HTTP_DEFAULT_MIN_INTERVAL_MS'),
      jitterMs: read('HTTP_DEFAULT_JITTER_MS'),
      maxConcurrency: read('HTTP_DEFAULT_MAX_CONCURRENCY'),
      rateLimitCooldownMs: read('HTTP_DEFAULT_RATE_LIMIT_COOLDOWN_MS'),
    },
    sources: {
      getonbrd: {
        minIntervalMs: read('HTTP_GETONBRD_MIN_INTERVAL_MS'),
        jitterMs: read('HTTP_GETONBRD_JITTER_MS'),
        maxConcurrency: read('HTTP_GETONBRD_MAX_CONCURRENCY'),
        rateLimitCooldownMs: read('HTTP_GETONBRD_RATE_LIMIT_COOLDOWN_MS'),
      },
      linkedin: {
        minIntervalMs: read('HTTP_LINKEDIN_MIN_INTERVAL_MS'),
        jitterMs: read('HTTP_LINKEDIN_JITTER_MS'),
        maxConcurrency: read('HTTP_LINKEDIN_MAX_CONCURRENCY'),
        rateLimitCooldownMs: read('HTTP_LINKEDIN_RATE_LIMIT_COOLDOWN_MS'),
      },
    },
  };
}
