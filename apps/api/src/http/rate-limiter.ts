import type { Clock } from './clock.js';

/** How fast the client may call one source. */
export interface RateLimit {
  /** Minimum time between the starts of two requests. */
  readonly minIntervalMs: number;
  /** A random extra of `[0, jitterMs)` is added to each interval, so requests are not periodic. */
  readonly jitterMs: number;
  /** Requests in flight at the same time. */
  readonly maxConcurrency: number;
}

/**
 * Paces the requests to one source: at most `maxConcurrency` in flight, and starts spaced by at
 * least `minIntervalMs` (plus jitter). Waiting requests start in arrival order.
 *
 * A small hand-written limiter rather than `bottleneck` or `p-throttle`: it needs to take its time
 * and sleep from an injected {@link Clock} so tests never really wait, and it needs to be pushed
 * back when a source answers `429` (`deferUntil`). Neither library does both, and this is short.
 */
export class RateLimiter {
  #active = 0;
  #nextStartAt = Number.NEGATIVE_INFINITY;
  /** Settles when the previous caller has taken its slot; callers queue behind it. */
  #queue: Promise<unknown> = Promise.resolve();
  readonly #slotWaiters = new Set<() => void>();

  constructor(
    readonly limit: RateLimit,
    private readonly clock: Clock,
  ) {}

  /** Runs `task` once the source's pacing allows it. Rejects with the abort reason on abort. */
  async run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    await this.#acquire(signal);
    try {
      return await task();
    } finally {
      this.#release();
    }
  }

  /** Holds back every request (queued or future) until `time`, e.g. after a `429`. */
  deferUntil(time: number): void {
    this.#nextStartAt = Math.max(this.#nextStartAt, time);
  }

  async #acquire(signal: AbortSignal | undefined): Promise<void> {
    const previous = this.#queue;
    const turn = Promise.withResolvers<undefined>();
    this.#queue = turn.promise;
    try {
      await previous;
      signal?.throwIfAborted();
      while (this.#active >= this.limit.maxConcurrency) {
        await this.#waitForSlot(signal);
        signal?.throwIfAborted();
      }
      const wait = this.#nextStartAt - this.clock.now();
      if (wait > 0) await this.clock.sleep(wait, signal);
      const jitter = this.clock.random() * this.limit.jitterMs;
      this.#nextStartAt = this.clock.now() + this.limit.minIntervalMs + jitter;
      this.#active += 1;
    } finally {
      // Let the next caller in, whether this one got its slot or gave up.
      turn.resolve(undefined);
    }
  }

  #release(): void {
    this.#active -= 1;
    for (const wake of this.#slotWaiters) wake();
    this.#slotWaiters.clear();
  }

  #waitForSlot(signal: AbortSignal | undefined): Promise<void> {
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        this.#slotWaiters.delete(wake);
        reject(signal?.reason as Error); // The abort reason is an Error unless the caller says not.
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
