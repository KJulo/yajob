import { jobSource, type SearchQuery } from '@yajob/shared';
import { describe, expect, it } from 'vitest';

import { fakeJob, FakeJobProvider, searchContext } from '../../../../test/fake-job-provider.js';
import { consumeSearch } from './consume-search.js';
import {
  type JobSearch,
  SEARCH_COMPLETE,
  type SearchOutcome,
  searchStopped,
} from './job-provider.js';
import { JobProviderError } from './job-provider.errors.js';

const SOURCE = jobSource('fake-board');
const JOBS = ['a', 'b', 'c'].map((externalId) => fakeJob(SOURCE, { externalId }));
const QUERY: SearchQuery = {
  keywords: ['react'],
  location: null,
  workModes: [],
  postedWithinDays: null,
};

/** A fake provider's search over `JOBS` that ends with `end`. */
function search(
  end: SearchOutcome | Error,
  jobs = JOBS,
  signal?: AbortSignal,
): { provider: FakeJobProvider; search: JobSearch } {
  const provider = new FakeJobProvider({ source: SOURCE, jobs, end });
  return { provider, search: provider.search(QUERY, searchContext(signal)) };
}

/** Reads a search with `consumeSearch`, collecting the external ids of the yielded jobs. */
async function consume(jobSearch: JobSearch) {
  const seen: string[] = [];
  const outcome = await consumeSearch(jobSearch, (job) => {
    seen.push(job.externalId);
  });
  return { seen, outcome };
}

describe('consumeSearch', () => {
  it('hands every job over and reports a search that went through every page', async () => {
    const { provider, search: jobSearch } = search(SEARCH_COMPLETE);

    expect(await consume(jobSearch)).toEqual({
      seen: ['a', 'b', 'c'],
      outcome: { complete: true },
    });
    expect(provider.queries).toEqual([QUERY]);
  });

  it('reports a search the provider stopped because of its budget', async () => {
    expect(await consume(search(searchStopped('budget'), JOBS.slice(0, 2)).search)).toEqual({
      seen: ['a', 'b'],
      outcome: { complete: false, reason: 'budget', error: null },
    });
  });

  it.each([
    ['rate_limited', 'rate_limited'],
    ['blocked', 'blocked'],
    ['transient', 'error'],
    ['fatal', 'error'],
  ] as const)(
    'keeps the jobs seen before a %s error and reports the search as partial (%s)',
    async (kind, reason) => {
      const error = new JobProviderError(SOURCE, kind, 'page 2 failed', { retryAfterMs: 60_000 });

      expect(await consume(search(error, JOBS.slice(0, 1)).search)).toEqual({
        seen: ['a'],
        outcome: { complete: false, reason, error },
      });
      expect(error.message).toBe('fake-board: page 2 failed');
      expect(error.retryAfterMs).toBe(60_000);
    },
  );

  it('reports an unexpected error as a partial search', async () => {
    const error = new TypeError('Cannot read properties of undefined');

    expect(await consume(search(error, []).search)).toEqual({
      seen: [],
      outcome: { complete: false, reason: 'error', error },
    });
  });

  it('reports an aborted search', async () => {
    const controller = new AbortController();
    const { search: jobSearch } = search(SEARCH_COMPLETE, JOBS, controller.signal);

    const seen: string[] = [];
    const outcome = await consumeSearch(jobSearch, (job) => {
      seen.push(job.externalId);
      controller.abort();
    });

    expect(seen).toEqual(['a']);
    expect(outcome).toMatchObject({ complete: false, reason: 'aborted' });
  });

  it('classifies custom abort reasons and AbortSignal.timeout() as aborted when signal is passed', async () => {
    const customReason = new Error('run stopped by user');
    const controller = new AbortController();
    const { search: customSearch } = search(SEARCH_COMPLETE, JOBS, controller.signal);

    const customOutcome = await consumeSearch(
      customSearch,
      () => {
        controller.abort(customReason);
      },
      controller.signal,
    );
    expect(customOutcome).toEqual({ complete: false, reason: 'aborted', error: customReason });

    const timeoutSignal = AbortSignal.timeout(1);
    await new Promise((resolve) => setTimeout(resolve, 15));
    const { search: timedOutSearch } = search(SEARCH_COMPLETE, JOBS, timeoutSignal);

    const timeoutOutcome = await consumeSearch(timedOutSearch, () => undefined, timeoutSignal);
    expect(timeoutOutcome).toMatchObject({ complete: false, reason: 'aborted' });
    if (!timeoutOutcome.complete) {
      expect(timeoutOutcome.error?.name).toBe('TimeoutError');
    }
  });

  it('never reports a search that returned no outcome as complete', async () => {
    // A buggy provider: TypeScript requires the outcome, but a cast or plain JavaScript can skip it.
    async function* noOutcome() {
      await Promise.resolve();
      yield* JOBS;
    }

    const { seen, outcome } = await consume(noOutcome() as unknown as JobSearch);

    expect(seen).toEqual(['a', 'b', 'c']);
    expect(outcome).toMatchObject({ complete: false, reason: 'error' });
  });

  it('closes the search and rethrows when the caller fails', async () => {
    let closed = false;
    async function* closable(): JobSearch {
      try {
        await Promise.resolve();
        yield* JOBS;
        return SEARCH_COMPLETE;
      } finally {
        closed = true;
      }
    }
    const failure = new Error('database is locked');

    await expect(
      consumeSearch(closable(), () => {
        throw failure;
      }),
    ).rejects.toBe(failure);
    expect(closed).toBe(true);
  });

  it('rethrows the caller error even if search.return() throws synchronously', async () => {
    const job = JOBS[0];
    expect(job).toBeDefined();
    if (job === undefined) {
      return;
    }
    const mockSearch = {
      next: () => Promise.resolve({ done: false as const, value: job }),
      return: () => {
        throw new Error('return exploded synchronously');
      },
      throw: () => Promise.reject(new Error('not used')),
      [Symbol.asyncIterator]() {
        return this;
      },
    } as unknown as JobSearch;
    const failure = new Error('caller failed');

    await expect(
      consumeSearch(mockSearch, () => {
        throw failure;
      }),
    ).rejects.toBe(failure);
  });
});
