import type { JobSource } from '@yajob/shared';

/**
 * How a provider request failed, which tells the orchestrator what to do next:
 *
 * - `rate_limited`: the source answered `429` or an equivalent. Stop the run for this source and
 *   back off; never retry in a tight loop.
 * - `blocked`: the source refused the request (bot challenge, `403`, authwall). Stop and report it;
 *   never try to get around it.
 * - `transient`: a failure that may pass (timeout, connection reset, `5xx`). Retrying later is fine.
 * - `fatal`: retrying will not help (unexpected markup or payload, provider bug).
 */
export type JobProviderErrorKind = 'rate_limited' | 'blocked' | 'transient' | 'fatal';

/** Error a provider throws from `search()` or `fetchDetail()`. */
export class JobProviderError extends Error {
  override readonly name = 'JobProviderError';
  readonly source: JobSource;
  readonly kind: JobProviderErrorKind;
  /** How long the source asked to wait (`Retry-After`), or `null` when it did not say. */
  readonly retryAfterMs: number | null;

  constructor(
    source: JobSource,
    kind: JobProviderErrorKind,
    message: string,
    options: { retryAfterMs?: number | null; cause?: unknown } = {},
  ) {
    super(`${source}: ${message}`, { cause: options.cause });
    this.source = source;
    this.kind = kind;
    this.retryAfterMs = options.retryAfterMs ?? null;
  }
}

/** No registered provider has this source id. */
export class UnknownJobSourceError extends Error {
  override readonly name = 'UnknownJobSourceError';

  constructor(
    readonly source: string,
    readonly registered: readonly JobSource[],
  ) {
    super(
      `Unknown job source ${JSON.stringify(source)}. Registered sources: ${registered.join(', ') || 'none'}.`,
    );
  }
}

/** The provider exists but is not enabled (see `ENABLED_JOB_SOURCES`). */
export class JobSourceDisabledError extends Error {
  override readonly name = 'JobSourceDisabledError';

  constructor(
    readonly source: JobSource,
    /** Whether the source is an opt-in restricted source (its notice is in its metadata). */
    readonly restricted: boolean,
    /** The restricted source's warning notice, or `null` when the source is not restricted. */
    readonly notice: string | null = null,
  ) {
    super(
      restricted
        ? `Job source "${source}" is an opt-in restricted source and is disabled. Read its notice, then add it to ENABLED_JOB_SOURCES to enable it.`
        : `Job source "${source}" is disabled. Add it to ENABLED_JOB_SOURCES to enable it.`,
    );
  }
}
