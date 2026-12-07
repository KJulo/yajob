import type { NormalizedJob } from '@yajob/shared';

import { type JobSearch, type SearchOutcome, searchStopped } from './job-provider.js';
import { JobProviderError } from './job-provider.errors.js';

/**
 * Reads a provider's search to the end: calls `onJob` for each yielded job, in order, and resolves
 * the {@link SearchOutcome}. It never rejects because of the provider: an error thrown by the search
 * becomes a partial outcome (`rate_limited`, `blocked`, `aborted` or `error`), and the jobs yielded
 * before it have already been handed to `onJob`. A search that ends without returning an outcome
 * counts as partial too, so a provider bug can never make a cut-short run look complete.
 *
 * Pass the `AbortSignal` given to `search()` so custom abort reasons and `AbortSignal.timeout()`
 * (`TimeoutError`) are also classified as `'aborted'` rather than `'error'`.
 *
 * If `onJob` throws, the search is closed (so the provider can clean up) and the error is rethrown.
 */
export async function consumeSearch<TJob extends NormalizedJob>(
  search: JobSearch<TJob>,
  onJob: (job: TJob) => void | Promise<void>,
  signal?: AbortSignal,
): Promise<SearchOutcome> {
  for (;;) {
    let step: IteratorResult<TJob, SearchOutcome | undefined>;
    try {
      step = await search.next();
    } catch (error) {
      return outcomeOfError(error, signal);
    }
    if (step.done === true) {
      return (
        step.value ??
        searchStopped('error', new Error('The search ended without returning an outcome.'))
      );
    }
    try {
      await onJob(step.value);
    } catch (error) {
      try {
        await search.return(searchStopped('error', toError(error)));
      } catch {
        // Keep the caller's error if closing the iterator also fails (including synchronously).
      }
      throw error;
    }
  }
}

function outcomeOfError(error: unknown, signal?: AbortSignal): SearchOutcome {
  if (error instanceof JobProviderError) {
    switch (error.kind) {
      case 'rate_limited':
      case 'blocked':
        return searchStopped(error.kind, error);
      case 'transient':
      case 'fatal':
        return searchStopped('error', error);
    }
  }
  if (
    (signal?.aborted === true && error === signal.reason) ||
    (error instanceof Error && error.name === 'AbortError')
  ) {
    return searchStopped('aborted', toError(error));
  }
  return searchStopped('error', toError(error));
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}
