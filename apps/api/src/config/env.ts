import { z } from 'zod';

import { DEFAULT_DATABASE_URL, sqliteUrlProblem } from './database-url.js';

/** A whole number of milliseconds, read from a string. */
function milliseconds(defaultValue: number) {
  return z.coerce
    .number({ error: 'Must be a whole number of milliseconds' })
    .int()
    .min(0)
    .default(defaultValue);
}

/** A whole number within `[min, max]`, read from a string. */
function wholeNumber(defaultValue: number, min: number, max: number) {
  return z.coerce
    .number({ error: 'Must be a whole number' })
    .int()
    .min(min)
    .max(max)
    .default(defaultValue);
}

/** HTTP statuses the client may retry: `429` and `5xx`. Other `4xx` are never retried. */
const retryStatuses = z
  .string()
  .transform((value, context) => {
    const statuses = value
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part !== '')
      .map(Number);
    const invalid = statuses.filter(
      (status) => !Number.isInteger(status) || (status !== 429 && (status < 500 || status > 599)),
    );
    if (invalid.length > 0) {
      context.addIssue({
        code: 'custom',
        message: 'Must be a comma-separated list of 429 and 5xx statuses',
      });
      return z.NEVER;
    }
    return statuses;
  })
  .default([429, 500, 502, 503, 504]);

/**
 * Environment variables the API reads. Every variable has a default, so the API runs with zero
 * configuration; `.env.example` documents them. Invalid values stop the API at startup.
 */
export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  /**
   * Interface to listen on. `127.0.0.1` keeps the API reachable from this machine only; set
   * `0.0.0.0` (or a specific address) to opt in to your network.
   */
  HOST: z
    .union([z.ipv4(), z.ipv6(), z.hostname()], { error: 'Must be an IP address or a hostname' })
    .default('127.0.0.1'),
  PORT: z.coerce.number({ error: 'Must be a port number' }).int().min(1).max(65_535).default(3001),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  /**
   * SQLite database, as `file:<path>`. A relative path is resolved against `apps/api`, not the
   * working directory. The default keeps the data in `apps/api/data/yajob.db`.
   */
  DATABASE_URL: z
    .string()
    .superRefine((url, context) => {
      const problem = sqliteUrlProblem(url);
      if (problem !== null) {
        context.addIssue({ code: 'custom', message: problem });
      }
    })
    .default(DEFAULT_DATABASE_URL),

  // Outbound HTTP client used by the job source providers (`src/http`, see apps/api/README.md).
  /**
   * `User-Agent` sent with every outbound request. Defaults to
   * `YaJob/<version> (+https://github.com/KJulo/yajob)`. It must identify YaJob honestly: browser
   * user agents are rejected (see the provider rules in CONTRIBUTING.md).
   */
  HTTP_USER_AGENT: z
    .string()
    .trim()
    .min(1)
    .refine((value) => !/^mozilla\//i.test(value), {
      error: 'Must identify YaJob honestly, not impersonate a browser',
    })
    .optional(),
  /** Timeout of one attempt, from sending the request to reading the whole body. */
  HTTP_TIMEOUT_MS: wholeNumber(30_000, 1, 600_000),
  /** Attempts per request, the first one included. Only `GET` and `HEAD` are ever retried. */
  HTTP_MAX_ATTEMPTS: wholeNumber(3, 1, 10),
  /** Base and cap of the exponential backoff (with full jitter) between attempts. */
  HTTP_RETRY_BASE_DELAY_MS: milliseconds(1000),
  /** Also the longest wait the client accepts from a `Retry-After` before giving up. */
  HTTP_RETRY_MAX_DELAY_MS: milliseconds(60_000),
  HTTP_RETRY_STATUSES: retryStatuses,
  /** How many `429`s one request may retry; the next one fails with `RateLimitedError`. */
  HTTP_MAX_RATE_LIMIT_RETRIES: wholeNumber(1, 0, 10),

  // Per-source pacing. A source without its own settings uses the `DEFAULT` ones.
  // `MIN_INTERVAL_MS`: minimum time between the starts of two requests to the source, plus a
  // random extra of up to `JITTER_MS`. `MAX_CONCURRENCY`: requests in flight at once.
  // `RATE_LIMIT_COOLDOWN_MS`: how long to back off after a `429` without `Retry-After`.
  HTTP_DEFAULT_MIN_INTERVAL_MS: milliseconds(1000),
  HTTP_DEFAULT_JITTER_MS: milliseconds(0),
  HTTP_DEFAULT_MAX_CONCURRENCY: wholeNumber(1, 1, 100),
  HTTP_DEFAULT_RATE_LIMIT_COOLDOWN_MS: milliseconds(30_000),
  // GetOnBrd allows 20 requests every 5 seconds per IP (docs/sources/getonbrd.md).
  HTTP_GETONBRD_MIN_INTERVAL_MS: milliseconds(500),
  HTTP_GETONBRD_JITTER_MS: milliseconds(0),
  HTTP_GETONBRD_MAX_CONCURRENCY: wholeNumber(1, 1, 100),
  HTTP_GETONBRD_RATE_LIMIT_COOLDOWN_MS: milliseconds(10_000),
  // LinkedIn rate limits aggressively: sequential requests, at least 30 s apart plus 0-10 s of
  // jitter, and a 5 minute back-off after a 429 (docs/sources/linkedin.md).
  HTTP_LINKEDIN_MIN_INTERVAL_MS: milliseconds(30_000),
  HTTP_LINKEDIN_JITTER_MS: milliseconds(10_000),
  HTTP_LINKEDIN_MAX_CONCURRENCY: wholeNumber(1, 1, 100),
  HTTP_LINKEDIN_RATE_LIMIT_COOLDOWN_MS: milliseconds(300_000),
});

export type Env = z.infer<typeof envSchema>;

/**
 * `validate` function for `ConfigModule.forRoot`. Throwing here aborts the bootstrap, so a
 * missing or invalid variable fails fast with a readable list of problems.
 */
export function validateEnv(config: Record<string, unknown>): Env {
  const result = envSchema.safeParse(config);
  if (!result.success) {
    throw new Error(`Invalid environment configuration:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}
