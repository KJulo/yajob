import type { Env } from '../config/env.js';
import type { HttpClientConfig } from './http-client.js';
import { defaultUserAgent } from './user-agent.js';

/** Reads one validated environment variable, e.g. through `ConfigService.get`. */
export type EnvReader = <K extends keyof Env>(key: K) => Env[K];

/** Builds the HTTP client's configuration from the validated environment. */
export function httpClientConfigFromEnv(read: EnvReader): HttpClientConfig {
  return {
    userAgent: read('HTTP_USER_AGENT') ?? defaultUserAgent(),
    retryStatuses: read('HTTP_RETRY_STATUSES'),
    defaultPolicy: {
      minIntervalMs: read('HTTP_MIN_INTERVAL_MS'),
      jitterMs: read('HTTP_JITTER_MS'),
      maxConcurrency: read('HTTP_MAX_CONCURRENCY'),
      rateLimitCooldownMs: read('HTTP_RATE_LIMIT_COOLDOWN_MS'),
      stopOn429: false,
      timeoutMs: read('HTTP_TIMEOUT_MS'),
      maxAttempts: read('HTTP_MAX_ATTEMPTS'),
      retryBaseDelayMs: read('HTTP_RETRY_BASE_DELAY_MS'),
      retryMaxDelayMs: read('HTTP_RETRY_MAX_DELAY_MS'),
      maxRateLimitRetries: read('HTTP_MAX_RATE_LIMIT_RETRIES'),
    },
    sourceOverrides: read('HTTP_SOURCE_OVERRIDES'),
  };
}
