import { abortReason, type Clock } from './clock.js';

/** How fast the client may call one source. */
export interface RateLimit {
  /** Minimum time between the starts of two requests. */
  readonly minIntervalMs: number;
  /** A random extra of `[0, jitterMs)` is added to each interval, so requests are not periodic. */
  readonly jitterMs: number;
  /** Requests in flight at the same time. */
  readonly maxConcurrency: number;
}

export interface RunOptions {
  /** Cancels the wait (and only the wait: the task itself gets the signal separately). */
  readonly signal?: AbortSignal | undefined;
  /**
   * Longest this caller accepts to wait for a cooldown set by {@link RateLimiter.deferUntil}.
   * When the source is cooling down for longer, `run` rejects with {@link SourceCoolingDownError}
   * instead of waiting. Spacing waits are not limited.
   */
  readonly maxCooldownWaitMs?: number;
}

/** The source is cooling down (after a `429`) for longer than the caller is willing to wait. */
export class SourceCoolingDownError extends Error {
  override readonly name = 'SourceCoolingDownError';

  constructor(
    /** End of the cooldown, in milliseconds since the epoch. */
    readonly until: number,
  ) {
    super(`The source is cooling down until ${new Date(until).toISOString()}`);
  }
}

interface QueuedCaller {
  /** Hands the head of the queue over to this caller. */
  readonly admit: () => void;
}

/**
 * Paces the requests to one source: at most `maxConcurrency` in flight, starts spaced by at least
 * `minIntervalMs` (plus jitter), and nothing before the end of a cooldown (`deferUntil`). Callers
 * get in strictly in arrival order; one that aborts leaves the queue at once.
 *
 * A small hand-written limiter rather than `bottleneck` or `p-throttle`: it takes its time and
 * sleeps from an injected {@link Clock}, so tests never really wait, and it supports a source-wide
 * cooldown after a `429`. Neither library does both.
 *
 * One caller at a time (the head of the queue) waits for a free slot and for its start time; the
 * others wait in `#queue` until the head has started.
 */
export class RateLimiter {
  #active = 0;
  /** Earliest start allowed by the spacing between requests. */
  #nextStartAt = Number.NEGATIVE_INFINITY;
  /** Earliest start allowed by a cooldown. Kept apart so the spacing never overwrites it. */
  #cooldownUntil = Number.NEGATIVE_INFINITY;
  /** Whether a caller is at the head of the queue. */
  #headTaken = false;
  readonly #queue: QueuedCaller[] = [];
  readonly #slotWaiters = new Set<() => void>();

  constructor(
    /** Read at every start, so it can change (e.g. when a source registers its policy). */
    public limit: RateLimit,
    private readonly clock: Clock,
  ) {}

  /** Runs `task` once the source's pacing allows it. Rejects with `signal.reason` on abort. */
  async run<T>(task: () => Promise<T>, options: RunOptions = {}): Promise<T> {
    await this.#acquire(options.signal, options.maxCooldownWaitMs ?? Number.POSITIVE_INFINITY);
    try {
      return await task();
    } finally {
      this.#release();
    }
  }

  /** Holds back every request (queued or future) until `time`, e.g. after a `429`. */
  deferUntil(time: number): void {
    if (!Number.isFinite(time)) return;
    this.#cooldownUntil = Math.max(this.#cooldownUntil, time);
  }

  async #acquire(signal: AbortSignal | undefined, maxCooldownWaitMs: number): Promise<void> {
    signal?.throwIfAborted();
    await this.#takeHead(signal);
    try {
      signal?.throwIfAborted();
      while (this.#active >= this.limit.maxConcurrency) {
        await this.#waitForSlot(signal);
      }
      // Loop rather than sleep once: while this caller sleeps, a running request can meet a 429
      // and push the cooldown further, and the new deadline must be honored.
      for (;;) {
        signal?.throwIfAborted();
        const now = this.clock.now();
        if (this.#cooldownUntil - now > maxCooldownWaitMs) {
          throw new SourceCoolingDownError(this.#cooldownUntil);
        }
        const startAt = Math.max(this.#nextStartAt, this.#cooldownUntil);
        if (startAt <= now) break;
        await this.clock.sleep(startAt - now, signal);
      }
      const jitter = this.clock.random() * this.limit.jitterMs;
      this.#nextStartAt = this.clock.now() + this.limit.minIntervalMs + jitter;
      this.#active += 1;
    } finally {
      this.#passHead();
    }
  }

  #release(): void {
    this.#active -= 1;
    for (const wake of this.#slotWaiters) wake();
    this.#slotWaiters.clear();
  }

  /** Waits until this caller is at the head of the queue. */
  #takeHead(signal: AbortSignal | undefined): Promise<void> {
    if (!this.#headTaken) {
      this.#headTaken = true;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const caller: QueuedCaller = {
        admit: () => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        },
      };
      const onAbort = () => {
        const index = this.#queue.indexOf(caller);
        if (index !== -1) this.#queue.splice(index, 1);
        if (signal) reject(abortReason(signal));
      };
      this.#queue.push(caller);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  /** Hands the head of the queue to the next caller, in arrival order. */
  #passHead(): void {
    const next = this.#queue.shift();
    if (next === undefined) this.#headTaken = false;
    else next.admit();
  }

  #waitForSlot(signal: AbortSignal | undefined): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(abortReason(signal));
        return;
      }
      const onAbort = () => {
        this.#slotWaiters.delete(wake);
        if (signal) reject(abortReason(signal));
      };
      const wake = () => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      };
      this.#slotWaiters.add(wake);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }
}
