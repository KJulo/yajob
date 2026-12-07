import type { FullJob, NormalizedJob } from '@yajob/shared';
import { describe, expect, expectTypeOf, it } from 'vitest';

import { FakeJobProvider } from '../../../../test/fake-job-provider.js';
import {
  isTwoPhaseProvider,
  type JobDetailResult,
  type JobProvider,
  type JobSearch,
  SEARCH_COMPLETE,
  type SinglePhaseJobProvider,
  type TwoPhaseJobProvider,
} from './job-provider.js';

// Type-level checks of the contract; `pnpm typecheck` fails if one stops holding.
describe('JobProvider contract', () => {
  it('makes a single-phase search yield full jobs only', () => {
    type Yielded<T> = T extends JobSearch<infer TJob> ? TJob : never;

    expectTypeOf<Yielded<ReturnType<SinglePhaseJobProvider['search']>>>().toEqualTypeOf<FullJob>();
    expectTypeOf<
      Yielded<ReturnType<TwoPhaseJobProvider['search']>>
    >().toEqualTypeOf<NormalizedJob>();
  });

  it('gives a single-phase provider no fetchDetail and a two-phase one a required one', () => {
    expectTypeOf<SinglePhaseJobProvider['fetchDetail']>().toEqualTypeOf<undefined>();
    expectTypeOf<TwoPhaseJobProvider['fetchDetail']>().toBeFunction();
    expectTypeOf<
      Awaited<ReturnType<TwoPhaseJobProvider['fetchDetail']>>
    >().toEqualTypeOf<JobDetailResult>();
  });

  it('makes a search return its outcome', () => {
    expectTypeOf<JobSearch>().toExtend<AsyncGenerator<NormalizedJob, typeof SEARCH_COMPLETE>>();
  });

  it('tells the two kinds apart at runtime', () => {
    const twoPhase: JobProvider = new FakeJobProvider({ source: 'fake-board' });
    const singlePhase: JobProvider = {
      metadata: twoPhase.metadata,
      // eslint-disable-next-line require-yield -- A search with no results.
      async *search() {
        await Promise.resolve();
        return SEARCH_COMPLETE;
      },
    };

    expect(isTwoPhaseProvider(twoPhase)).toBe(true);
    expect(isTwoPhaseProvider(singlePhase)).toBe(false);
    if (isTwoPhaseProvider(twoPhase)) {
      expectTypeOf(twoPhase).toEqualTypeOf<TwoPhaseJobProvider>();
    }
  });
});
