/**
 * Time and randomness used by the HTTP client and its rate limiters. Injected so tests run on a
 * fake clock and never really wait.
 */
export interface Clock {
  /** Milliseconds since the epoch. */
  now(): number;
  /** Resolves after `ms`; rejects with `signal.reason` if the signal aborts first. */
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
  /** A number in `[0, 1)`, for jitter. */
  random(): number;
}

/** The reason a signal aborted, to reject with. It is an `Error` unless the caller chose not. */
export function abortReason(signal: AbortSignal): Error {
  return signal.reason as Error;
}

/**
 * `setTimeout` as a promise that rejects with `signal.reason` (not a generic `AbortError`) when the
 * signal aborts, and clears its timer and listener either way.
 */
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortReason(signal));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      if (signal) reject(abortReason(signal));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export const systemClock: Clock = {
  now: () => Date.now(),
  sleep,
  random: () => Math.random(),
};
