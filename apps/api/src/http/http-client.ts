import { type Clock, systemClock } from './clock.js';
import { HttpStatusError, NetworkError, RateLimitedError, TimeoutError } from './errors.js';
import { type RateLimit, RateLimiter } from './rate-limiter.js';
import { redactUrl } from './redact-url.js';
import { parseRetryAfter } from './retry-after.js';

/** Pacing and back-off for one source. */
export interface SourcePolicy extends RateLimit {
  /**
   * Back-off after a `429` that has no `Retry-After`. When it is longer than `retryMaxDelayMs`,
   * the client does not wait at all and throws `RateLimitedError` straight away.
   */
  readonly rateLimitCooldownMs: number;
}

export interface HttpClientConfig {
  /** Sent with every request. Callers cannot override it. */
  readonly userAgent: string;
  /** Timeout of one attempt, from sending the request to reading the whole body. */
  readonly timeoutMs: number;
  /** Attempts per request, the first one included. Only `GET` and `HEAD` are retried. */
  readonly maxAttempts: number;
  /** Exponential backoff with full jitter: `random() * min(max, base * 2^(attempt - 1))`. */
  readonly retryBaseDelayMs: number;
  /** Cap of the backoff, and the longest `Retry-After` the client is willing to wait. */
  readonly retryMaxDelayMs: number;
  /** Statuses that are retried: `429` and some `5xx`. Other statuses never are. */
  readonly retryStatuses: readonly number[];
  /** `429`s one request may retry before failing with `RateLimitedError`. */
  readonly maxRateLimitRetries: number;
  /** Policy of any source without its own entry in `sources`. */
  readonly defaultSource: SourcePolicy;
  readonly sources: Readonly<Record<string, SourcePolicy>>;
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
  /** Overrides the configured timeout of each attempt. */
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

type AttemptResult = { readonly latencyMs: number } & (
  | { readonly kind: 'response'; readonly response: Response; readonly body: string }
  | { readonly kind: 'timeout' | 'network'; readonly error: unknown }
);

/**
 * Outbound HTTP client shared by the job source providers. For each request it:
 *
 * - paces the calls per source (`source` is a key such as `getonbrd`), with one rate limiter per
 *   source shared by every request of that source in the process;
 * - retries `GET` and `HEAD` on network errors, timeouts and the configured statuses (`429`,
 *   `5xx`), with exponential backoff and full jitter, honoring `Retry-After`;
 * - stops after a bounded number of `429`s with a {@link RateLimitedError} that says when to come
 *   back, so the caller ends its run instead of hammering the source;
 * - sends the configured `User-Agent`, never cookies, and logs one line per attempt.
 *
 * It does not depend on Nest: `HttpClientModule` provides it, and tests construct it directly.
 */
export class HttpClient {
  readonly #fetch: typeof fetch;
  readonly #clock: Clock;
  readonly #logger: HttpLogger;
  readonly #sources: ReadonlyMap<string, SourcePolicy>;
  readonly #retryStatuses: ReadonlySet<number>;
  readonly #limiters = new Map<string, RateLimiter>();

  constructor(
    readonly config: HttpClientConfig,
    dependencies: HttpClientDependencies = {},
  ) {
    this.#fetch = dependencies.fetch ?? globalThis.fetch;
    this.#clock = dependencies.clock ?? systemClock;
    this.#logger = dependencies.logger ?? noopLogger;
    this.#sources = new Map(Object.entries(config.sources));
    this.#retryStatuses = new Set(config.retryStatuses);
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
   * for a non-`2xx` answer, {@link RateLimitedError} for repeated `429`s, {@link TimeoutError} or
   * {@link NetworkError} when no answer came, and the signal's reason when the caller aborts.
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
    const policy = this.#sources.get(source) ?? this.config.defaultSource;
    const limiter = this.#limiter(source, policy);
    // Retrying a request that changes state could apply it twice.
    const idempotent = method === 'GET' || method === 'HEAD';
    const maxAttempts = idempotent ? this.config.maxAttempts : 1;
    const timeoutMs = options.timeoutMs ?? this.config.timeoutMs;
    const { retryMaxDelayMs } = this.config;
    let rateLimitHits = 0;

    for (let attempt = 1; ; attempt += 1) {
      const result = await limiter.run(async () => {
        const outcome = await this.#attempt(target, method, headers, options, timeoutMs);
        if (outcome.kind === 'response' && outcome.response.status === 429) {
          // Hold back every request to this source, not only this one. Done before giving the
          // slot back, so a queued request cannot slip in. Capped, so a long cooldown does not
          // block later requests for minutes: they will meet their own 429 and give up.
          const waitMs = this.#rateLimitWait(outcome.response, policy, this.#clock.now());
          limiter.deferUntil(this.#clock.now() + Math.min(waitMs, retryMaxDelayMs));
        }
        return outcome;
      }, options.signal);
      const now = this.#clock.now();
      const fields = { source, method, url: logUrl, attempt, latencyMs: result.latencyMs };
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
        await this.#wait(failure, this.#backoff(attempt), options.signal);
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

      if (response.status === 429) {
        rateLimitHits += 1;
        const waitMs = this.#rateLimitWait(response, policy, now);
        const retry =
          canRetry &&
          this.#retryStatuses.has(429) &&
          rateLimitHits <= this.config.maxRateLimitRetries &&
          waitMs <= retryMaxDelayMs;
        if (!retry) {
          const retryAt = new Date(now + waitMs);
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
        const waitMs = retryAfterMs ?? this.#backoff(attempt);
        if (waitMs <= retryMaxDelayMs) {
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

  /** How long a `429` asks to wait: its `Retry-After`, or else the source's cooldown. */
  #rateLimitWait(response: Response, policy: SourcePolicy, now: number): number {
    return parseRetryAfter(response.headers.get('retry-after'), now) ?? policy.rateLimitCooldownMs;
  }

  /** Full jitter: a random wait between 0 and the exponential delay for this attempt. */
  #backoff(attempt: number): number {
    const { retryBaseDelayMs, retryMaxDelayMs } = this.config;
    const ceiling = Math.min(retryMaxDelayMs, retryBaseDelayMs * 2 ** (attempt - 1));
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
