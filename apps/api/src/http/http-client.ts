import {
  type SourcePolicy,
  type SourcePolicyPreset,
  sourcePolicyPresetSchema,
  sourcePolicySchema,
} from '../config/http-schemas.js';
import { type Clock, systemClock } from './clock.js';
import { HttpStatusError, NetworkError, RateLimitedError, TimeoutError } from './errors.js';
import { RateLimiter, SourceCoolingDownError } from './rate-limiter.js';
import { redactUrl } from './redact-url.js';
import { parseRetryAfter } from './retry-after.js';

export type { SourcePolicy, SourcePolicyPreset };

export interface HttpClientConfig {
  /** Sent with every request. Callers cannot override it. */
  readonly userAgent: string;
  /** Statuses that are retried: `429` and some `5xx`. Other statuses never are. */
  readonly retryStatuses: readonly number[];
  /** Policy of every source, before its registered preset and its overrides. */
  readonly defaultPolicy: SourcePolicy;
  /** Operator overrides per source (`HTTP_SOURCE_OVERRIDES`). They win over registered presets. */
  readonly sourceOverrides: Readonly<Record<string, SourcePolicyPreset>>;
}

/** The subset of pino's logger the client uses. */
export interface HttpLogger {
  info(fields: object, message: string): void;
  warn(fields: object, message: string): void;
}

export interface HttpClientDependencies {
  /** Defaults to the global `fetch` (undici). */
  readonly fetch?: typeof fetch;
  readonly clock?: Clock;
  readonly logger?: HttpLogger;
}

export type HttpMethod = 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface HttpRequestOptions {
  readonly method?: HttpMethod;
  /** Extra headers, such as `Accept-Language`. `User-Agent` and `Cookie` are not allowed. */
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
  /** Cancels the request, including its retries and waits. It rejects with the signal's reason. */
  readonly signal?: AbortSignal;
  /** Overrides the source's timeout of each attempt. */
  readonly timeoutMs?: number;
}

export type HttpGetOptions = Omit<HttpRequestOptions, 'method' | 'body'>;

export interface HttpResponse<T> {
  readonly status: number;
  readonly headers: Headers;
  /** Final URL, after redirects. */
  readonly url: string;
  readonly body: T;
  /** Attempts it took, the successful one included. */
  readonly attempts: number;
}

/** Headers the client owns: an honest, stable `User-Agent`, and no cookies (CONTRIBUTING.md). */
const FORBIDDEN_HEADERS = new Set(['user-agent', 'cookie']);

const noopLogger: HttpLogger = { info: () => undefined, warn: () => undefined };

type AttemptResult = {
  readonly latencyMs: number;
  /** End of the source cooldown this attempt's `429` set, in milliseconds since the epoch. */
  readonly cooldownUntil?: number;
} & (
  | { readonly kind: 'response'; readonly response: Response; readonly body: string }
  | { readonly kind: 'timeout' | 'network'; readonly error: unknown }
);

/**
 * Outbound HTTP client shared by the job source providers. For each request it:
 *
 * - paces the calls per source (`source` is a plain key such as `getonbrd`), with one rate limiter
 *   per source shared by every request of that source in the process;
 * - retries `GET` and `HEAD` on network errors, timeouts and the configured statuses (`429`,
 *   `5xx`), with exponential backoff and full jitter, honoring `Retry-After`;
 * - after a `429`, holds back the whole source for its cooldown, and fails with a
 *   {@link RateLimitedError} that says when to come back instead of waiting too long or
 *   retrying forever, so the caller ends its run;
 * - sends the configured `User-Agent`, never cookies, and logs one line per attempt.
 *
 * Each source's policy is the default policy, then the preset its provider registered with
 * {@link registerSource}, then the operator's overrides. The client keeps one limiter per source
 * key it has seen, for the life of the process; sources are a handful of fixed keys, not
 * user input.
 *
 * It does not depend on Nest: `HttpClientModule` provides it, and tests construct it directly.
 */
export class HttpClient {
  readonly #fetch: typeof fetch;
  readonly #clock: Clock;
  readonly #logger: HttpLogger;
  readonly #retryStatuses: ReadonlySet<number>;
  readonly #overrides: ReadonlyMap<string, SourcePolicyPreset>;
  readonly #registered = new Map<string, SourcePolicyPreset>();
  readonly #limiters = new Map<string, RateLimiter>();

  constructor(
    readonly config: HttpClientConfig,
    dependencies: HttpClientDependencies = {},
  ) {
    this.#fetch = dependencies.fetch ?? globalThis.fetch;
    this.#clock = dependencies.clock ?? systemClock;
    this.#logger = dependencies.logger ?? noopLogger;
    this.#retryStatuses = new Set(config.retryStatuses);
    this.#overrides = new Map(Object.entries(config.sourceOverrides));
  }

  /**
   * Sets a source's own policy, on top of the defaults: a provider module calls it once at
   * startup with its preset (see `source-presets.ts`). Fields it leaves out keep the default, and
   * the operator's `HTTP_SOURCE_OVERRIDES` still win. Registering again replaces the preset.
   */
  registerSource(source: string, preset: SourcePolicyPreset): void {
    if (source.trim() === '') throw new TypeError('A source key must not be empty');
    this.#registered.set(source, sourcePolicyPresetSchema.parse(preset));
    const limiter = this.#limiters.get(source);
    if (limiter) limiter.limit = this.policyFor(source);
  }

  /** The policy a request to `source` uses. */
  policyFor(source: string): SourcePolicy {
    const merged: Record<string, unknown> = { ...this.config.defaultPolicy };
    for (const preset of [this.#registered.get(source), this.#overrides.get(source)]) {
      for (const [field, value] of Object.entries(preset ?? {})) {
        if (value !== undefined) merged[field] = value;
      }
    }
    return sourcePolicySchema.parse(merged);
  }

  /** Current time according to the clock used for request and cooldown calculations. */
  now(): number {
    return this.#clock.now();
  }

  /** `GET` a URL and return its body as text. */
  getText(source: string, url: string | URL, options: HttpGetOptions = {}) {
    return this.request(source, url, { ...options, method: 'GET' });
  }

  /**
   * `GET` a URL and parse its body as JSON. The body is `unknown`: validate it with zod. Throws a
   * `SyntaxError` when the body is not JSON.
   */
  async getJson(
    source: string,
    url: string | URL,
    options: HttpGetOptions = {},
  ): Promise<HttpResponse<unknown>> {
    const hasAccept = Object.keys(options.headers ?? {}).some(
      (name) => name.toLowerCase() === 'accept',
    );
    const headers = hasAccept
      ? options.headers
      : { ...options.headers, accept: 'application/json' };
    const response = await this.getText(source, url, { ...options, ...(headers && { headers }) });
    const body: unknown = JSON.parse(response.body);
    return { ...response, body };
  }

  /**
   * Send a request and return the response with its body as text. Throws {@link HttpStatusError}
   * for a non-`2xx` answer, {@link RateLimitedError} when the source is rate limiting,
   * {@link TimeoutError} or {@link NetworkError} when no answer came, and the signal's reason when
   * the caller aborts.
   */
  async request(
    source: string,
    url: string | URL,
    options: HttpRequestOptions = {},
  ): Promise<HttpResponse<string>> {
    const method = options.method ?? 'GET';
    const target = new URL(url);
    const logUrl = redactUrl(target);
    const headers = this.#headers(options.headers);
    const policy = this.policyFor(source);
    const limiter = this.#limiter(source, policy);
    // Retrying a request that changes state could apply it twice.
    const idempotent = method === 'GET' || method === 'HEAD';
    const maxAttempts = idempotent ? policy.maxAttempts : 1;
    const timeoutMs = options.timeoutMs ?? policy.timeoutMs;
    let rateLimitHits = 0;

    for (let attempt = 1; ; attempt += 1) {
      const base = { source, method, url: logUrl, attempt };
      let result: AttemptResult;
      try {
        result = await limiter.run(
          async () => {
            const outcome = await this.#attempt(target, method, headers, options, timeoutMs);
            if (outcome.kind !== 'response' || outcome.response.status !== 429) return outcome;
            // Hold back every request to this source, for the full cooldown, before giving the
            // slot back, so a queued request cannot slip in.
            const hitAt = this.#clock.now();
            const cooldownUntil = hitAt + this.#rateLimitWait(outcome.response, policy, hitAt);
            limiter.deferUntil(cooldownUntil);
            return { ...outcome, cooldownUntil };
          },
          { signal: options.signal, maxCooldownWaitMs: policy.retryMaxDelayMs },
        );
      } catch (error) {
        if (!(error instanceof SourceCoolingDownError)) throw error;
        // Another request met a 429 and the cooldown is longer than this one may wait.
        const retryAt = new Date(error.until);
        this.#logger.warn(
          { ...base, retryAt: retryAt.toISOString() },
          'HTTP request not sent; source is cooling down',
        );
        throw new RateLimitedError(source, logUrl, attempt - 1, retryAt);
      }

      const now = this.#clock.now();
      const fields = { ...base, latencyMs: result.latencyMs };
      const canRetry = idempotent && attempt < maxAttempts;

      if (result.kind !== 'response') {
        const error =
          result.kind === 'timeout'
            ? new TimeoutError(source, logUrl, attempt, timeoutMs)
            : new NetworkError(source, logUrl, attempt, result.error);
        const failure = { ...fields, error: error.message };
        if (!canRetry) {
          this.#logger.warn(failure, 'HTTP request failed');
          throw error;
        }
        await this.#wait(failure, this.#backoff(attempt, policy), options.signal);
        continue;
      }

      const { response } = result;
      const answered = { ...fields, status: response.status };
      if (response.ok) {
        this.#logger.info(answered, 'HTTP request');
        return {
          status: response.status,
          headers: response.headers,
          url: response.url === '' ? target.toString() : response.url,
          body: result.body,
          attempts: attempt,
        };
      }

      if (result.cooldownUntil !== undefined) {
        rateLimitHits += 1;
        const waitMs = Math.max(0, result.cooldownUntil - now);
        const retry =
          !policy.stopOn429 &&
          canRetry &&
          this.#retryStatuses.has(429) &&
          rateLimitHits <= policy.maxRateLimitRetries &&
          waitMs <= policy.retryMaxDelayMs;
        if (!retry) {
          const retryAt = new Date(result.cooldownUntil);
          this.#logger.warn(
            { ...answered, retryAt: retryAt.toISOString() },
            'HTTP request rate limited; giving up',
          );
          throw new RateLimitedError(source, logUrl, attempt, retryAt);
        }
        await this.#wait(answered, waitMs, options.signal);
        continue;
      }

      if (canRetry && this.#retryStatuses.has(response.status)) {
        const retryAfterMs = parseRetryAfter(response.headers.get('retry-after'), now);
        const waitMs = retryAfterMs ?? this.#backoff(attempt, policy);
        if (waitMs <= policy.retryMaxDelayMs) {
          await this.#wait(answered, waitMs, options.signal);
          continue;
        }
      }

      // A 4xx is often an expected answer (404 for a removed posting); the caller decides.
      if (response.status >= 500) this.#logger.warn(answered, 'HTTP request failed');
      else this.#logger.info(answered, 'HTTP request');
      throw new HttpStatusError(source, logUrl, attempt, response.status, response.statusText);
    }
  }

  async #attempt(
    target: URL,
    method: HttpMethod,
    headers: Headers,
    options: HttpRequestOptions,
    timeoutMs: number,
  ): Promise<AttemptResult> {
    const startedAt = this.#clock.now();
    const timeout = new AbortController();
    const timer = setTimeout(() => {
      timeout.abort();
    }, timeoutMs);
    const signal =
      options.signal === undefined
        ? timeout.signal
        : AbortSignal.any([options.signal, timeout.signal]);
    try {
      const response = await this.#fetch(target, {
        method,
        headers,
        signal,
        redirect: 'follow',
        ...(options.body !== undefined && { body: options.body }),
      });
      // The body is read under the same timeout. Error bodies are discarded unread.
      let body = '';
      if (response.ok) body = await response.text();
      else await response.body?.cancel();
      return { kind: 'response', response, body, latencyMs: this.#clock.now() - startedAt };
    } catch (error) {
      // The caller's own abort is not a failure to retry or wrap: rethrow its reason.
      options.signal?.throwIfAborted();
      const kind = timeout.signal.aborted ? 'timeout' : 'network';
      return { kind, error, latencyMs: this.#clock.now() - startedAt };
    } finally {
      clearTimeout(timer);
    }
  }

  async #wait(fields: object, waitMs: number, signal: AbortSignal | undefined): Promise<void> {
    this.#logger.warn({ ...fields, retryInMs: waitMs }, 'HTTP request failed; retrying');
    await this.#clock.sleep(waitMs, signal);
  }

  /**
   * How long a `429` holds back the source: its `Retry-After` (clamped to 24 hours), but never
   * less than the source's cooldown.
   */
  #rateLimitWait(response: Response, policy: SourcePolicy, now: number): number {
    const retryAfterMs = parseRetryAfter(response.headers.get('retry-after'), now) ?? 0;
    return Math.max(retryAfterMs, policy.rateLimitCooldownMs);
  }

  /** Full jitter: a random wait between 0 and the exponential delay for this attempt. */
  #backoff(attempt: number, policy: SourcePolicy): number {
    const ceiling = Math.min(policy.retryMaxDelayMs, policy.retryBaseDelayMs * 2 ** (attempt - 1));
    return Math.round(this.#clock.random() * ceiling);
  }

  #headers(extra: Readonly<Record<string, string>> | undefined): Headers {
    const headers = new Headers(extra);
    for (const name of FORBIDDEN_HEADERS) {
      if (headers.has(name)) {
        throw new TypeError(`The HTTP client does not let callers set the ${name} header`);
      }
    }
    headers.set('user-agent', this.config.userAgent);
    return headers;
  }

  #limiter(source: string, policy: SourcePolicy): RateLimiter {
    let limiter = this.#limiters.get(source);
    if (limiter === undefined) {
      limiter = new RateLimiter(policy, this.#clock);
      this.#limiters.set(source, limiter);
    }
    return limiter;
  }
}
