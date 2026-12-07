/** Base class of every error the HTTP client throws, except a caller's own abort. */
export class HttpClientError extends Error {
  override readonly name: string = 'HttpClientError';

  constructor(
    message: string,
    /** Source key the request was made for (for example `getonbrd`). */
    readonly source: string,
    /** Request URL, with sensitive query values redacted. Safe to log. */
    readonly url: string,
    /** Attempts made, the failing one included. */
    readonly attempts: number,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

/**
 * The server answered with a status outside `2xx`, and the client did not (or could no longer)
 * retry. Providers check `status` for expected answers, such as `404` for a removed posting.
 */
export class HttpStatusError extends HttpClientError {
  override readonly name: string = 'HttpStatusError';

  constructor(
    source: string,
    url: string,
    attempts: number,
    readonly status: number,
    readonly statusText: string,
  ) {
    super(`${source} answered ${String(status)} ${statusText}`.trim(), source, url, attempts);
  }
}

/**
 * The source keeps answering `429 Too Many Requests`. The client stopped retrying instead of
 * hammering it: the caller should end its run for this source (as partial) and not call it again
 * before `retryAt`.
 */
export class RateLimitedError extends HttpStatusError {
  override readonly name: string = 'RateLimitedError';

  constructor(
    source: string,
    url: string,
    attempts: number,
    /** Earliest time to call the source again: its `Retry-After`, or the source's cooldown. */
    readonly retryAt: Date,
  ) {
    super(source, url, attempts, 429, 'Too Many Requests');
    this.message = `${source} is rate limiting; next attempt at ${retryAt.toISOString()}`;
  }
}

/** One attempt took longer than the configured timeout (headers and body included). */
export class TimeoutError extends HttpClientError {
  override readonly name: string = 'TimeoutError';

  constructor(
    source: string,
    url: string,
    attempts: number,
    readonly timeoutMs: number,
  ) {
    super(`${source} did not answer within ${String(timeoutMs)} ms`, source, url, attempts);
  }
}

/** The request failed before an HTTP answer: DNS, refused or reset connection, TLS. */
export class NetworkError extends HttpClientError {
  override readonly name: string = 'NetworkError';

  constructor(source: string, url: string, attempts: number, cause: unknown) {
    super(`Request to ${source} failed: ${describeCause(cause)}`, source, url, attempts, { cause });
  }
}

function describeCause(cause: unknown): string {
  if (!(cause instanceof Error)) return String(cause);
  // undici reports `fetch failed` and puts the actual reason (ECONNREFUSED…) in `cause`.
  const inner: unknown = cause.cause;
  return inner instanceof Error ? `${cause.message} (${inner.message})` : cause.message;
}
