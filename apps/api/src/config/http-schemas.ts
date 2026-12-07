import { z } from 'zod';

/** Longest wait or cooldown the HTTP client ever uses: 24 hours. */
export const MAX_HTTP_DELAY_MS = 86_400_000;

const delayMs = z.number().int().min(0).max(MAX_HTTP_DELAY_MS);

/**
 * How the outbound HTTP client treats one source: pacing, back-off after `429`, retries and
 * timeout. Shared by the environment (`HTTP_*` variables, `HTTP_SOURCE_OVERRIDES`) and by the
 * presets that provider modules register with `HttpClient.registerSource`.
 */
export const sourcePolicySchema = z
  .object({
    /** Minimum time between the starts of two requests to the source. */
    minIntervalMs: delayMs,
    /** A random extra of `[0, jitterMs)` added to each interval, so requests are not periodic. */
    jitterMs: delayMs,
    /** Requests in flight at the same time. */
    maxConcurrency: z.number().int().min(1).max(100),
    /**
     * Minimum back-off after a `429`, for the whole source: it applies when the answer has no
     * `Retry-After`, and also when its `Retry-After` is shorter.
     */
    rateLimitCooldownMs: delayMs,
    /** Never retry a `429`: fail the request with `RateLimitedError` at once. */
    stopOn429: z.boolean(),
    /** Timeout of one attempt, from sending the request to reading the whole body. */
    timeoutMs: z.number().int().min(1).max(600_000),
    /** Attempts per request, the first one included. Only `GET` and `HEAD` are ever retried. */
    maxAttempts: z.number().int().min(1).max(10),
    /** Exponential backoff with full jitter: `random() * min(max, base * 2^(attempt - 1))`. */
    retryBaseDelayMs: delayMs,
    /**
     * Cap of the backoff, and the longest wait one request accepts (a `Retry-After`, a cooldown).
     * A longer wait fails the request with `RateLimitedError` instead.
     */
    retryMaxDelayMs: delayMs,
    /** `429`s one request may retry; the next one fails with `RateLimitedError`. */
    maxRateLimitRetries: z.number().int().min(0).max(10),
  })
  .strict();

export type SourcePolicy = z.infer<typeof sourcePolicySchema>;

/** Part of a {@link SourcePolicy}; the fields it leaves out keep their default. */
export const sourcePolicyPresetSchema = sourcePolicySchema.partial();

export type SourcePolicyPreset = z.infer<typeof sourcePolicyPresetSchema>;

/** A source key: lowercase letters, digits and dashes, such as `getonbrd`. */
export const SOURCE_KEY = /^[a-z0-9][a-z0-9-]*$/;

/**
 * An honest User-Agent: the `YaJob/<version>` product token, then the repository URL, optionally
 * followed by a printable-ASCII operator contact (RFC 9110 `ctext`, no parentheses, backslash or
 * non-ASCII so Node's `Headers` ByteString encoding always accepts it), e.g.
 * `YaJob/0.1.0 (+https://github.com/KJulo/yajob; ops@example.org)`.
 */
export const HONEST_USER_AGENT =
  /^YaJob\/\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)? \(\+https:\/\/github\.com\/KJulo\/yajob(?:; [\x21-\x27\x2A-\x5B\x5D-\x7E](?:[\x20-\x27\x2A-\x5B\x5D-\x7E]*[\x21-\x27\x2A-\x5B\x5D-\x7E])?)?\)$/;
