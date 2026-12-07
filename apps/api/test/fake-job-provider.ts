import { type DynamicModule, Global, Inject, Injectable, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  type FullJob,
  jobSource,
  type JobSourceMetadata,
  type NormalizedJob,
  type SearchQuery,
} from '@yajob/shared';

import { type Env, validateEnv } from '../src/config/env.js';
import {
  type JobDetailResult,
  type JobSearch,
  RegisterJobProvider,
  SEARCH_COMPLETE,
  type SearchContext,
  type SearchOutcome,
  type TwoPhaseJobProvider,
} from '../src/modules/discovery/index.js';

// A configurable job source for tests: no network, no fixtures, just the jobs you give it. It is a
// two-phase provider, so it exercises both `search()` and `fetchDetail()`.

/** A full, valid job of `source`. Pass `overrides` to change any field. */
export function fakeJob(source: string, overrides: Partial<NormalizedJob> = {}): FullJob {
  const externalId = overrides.externalId ?? 'job-1';
  return {
    source: jobSource(source),
    externalId,
    url: `https://${source}.example/jobs/${externalId}`,
    title: 'Frontend Developer',
    company: { name: 'Example Corp', url: null },
    locationRaw: 'Santiago, Chile',
    locations: [{ city: 'Santiago', region: null, country: 'Chile' }],
    workMode: 'remote',
    seniority: { raw: 'Senior', level: 'senior' },
    employmentType: 'full_time',
    salary: null,
    description: { html: '<p>Build things with React.</p>', text: null },
    tags: ['react'],
    published: { at: new Date('2026-12-01T00:00:00.000Z'), precision: 'day' },
    ...overrides,
    detailLevel: 'full',
  };
}

/** The same job as a search listing: only the fields a listing card has. */
export function fakeListing(job: FullJob): NormalizedJob {
  return {
    ...job,
    detailLevel: 'listing',
    seniority: null,
    employmentType: null,
    description: null,
  };
}

export interface FakeJobSourceOptions {
  /** Source id, e.g. `'fake-board'`. */
  readonly source: string;
  /** Makes it an opt-in restricted source with this notice. */
  readonly restrictionNotice?: string;
  /** Jobs `search()` yields, in order. Defaults to one job. */
  readonly jobs?: readonly NormalizedJob[];
  /**
   * How `search()` ends after yielding the jobs: an outcome to return, or an error to throw.
   * Defaults to `SEARCH_COMPLETE`.
   */
  readonly end?: SearchOutcome | Error;
  /** What `fetchDetail()` resolves per external id. Unknown ids resolve `{ status: 'gone' }`. */
  readonly details?: Readonly<Record<string, FullJob>>;
  /** Errors `fetchDetail()` rejects with, per external id (checked before `details`). */
  readonly detailErrors?: Readonly<Record<string, Error>>;
}

const FAKE_JOB_SOURCE_OPTIONS = Symbol('FAKE_JOB_SOURCE_OPTIONS');

@RegisterJobProvider()
@Injectable()
export class FakeJobProvider implements TwoPhaseJobProvider {
  readonly metadata: JobSourceMetadata;
  /** Every query `search()` received, for assertions. */
  readonly queries: SearchQuery[] = [];

  constructor(@Inject(FAKE_JOB_SOURCE_OPTIONS) private readonly options: FakeJobSourceOptions) {
    this.metadata = {
      source: jobSource(options.source),
      displayName: `Fake ${options.source}`,
      url: `https://${options.source}.example`,
      restriction:
        options.restrictionNotice === undefined ? null : { notice: options.restrictionNotice },
      serverFilters: ['location'],
      staleAfterHours: null,
    };
  }

  async *search(query: SearchQuery, context: SearchContext): JobSearch {
    this.queries.push(query);
    const jobs = this.options.jobs ?? [fakeJob(this.options.source)];
    for (const job of jobs) {
      context.signal.throwIfAborted();
      // Simulates a request per job, so tests can interleave with it.
      await Promise.resolve();
      yield job;
    }
    const end = this.options.end ?? SEARCH_COMPLETE;
    if (end instanceof Error) {
      throw end;
    }
    return end;
  }

  /** Every external id `fetchDetail()` was called with, for assertions. */
  readonly detailRequests: string[] = [];

  fetchDetail(externalId: string): Promise<JobDetailResult> {
    this.detailRequests.push(externalId);
    const error = this.options.detailErrors?.[externalId];
    if (error !== undefined) {
      return Promise.reject(error);
    }
    const job = this.options.details?.[externalId];
    return Promise.resolve(job === undefined ? { status: 'gone' } : { status: 'found', job });
  }
}

/**
 * A Nest module that registers one {@link FakeJobProvider}, the way a real source module does.
 * Call `register()` once per fake source; each call gets its own provider instance.
 */
@Module({})
export class FakeJobSourceModule {
  static register(options: FakeJobSourceOptions): DynamicModule {
    return {
      module: FakeJobSourceModule,
      providers: [{ provide: FAKE_JOB_SOURCE_OPTIONS, useValue: options }, FakeJobProvider],
    };
  }
}

/**
 * A global `ConfigService` built from `env` (validated like the real one), for tests that import a
 * feature module without the whole app. It never reads or writes `process.env`, and defaults to
 * an isolated in-memory SQLite database so tests never open the development database.
 */
export function testConfigModule(env: Record<string, string> = {}): DynamicModule {
  @Global()
  @Module({})
  class TestConfigModule {}

  const testEnv: Record<string, string> = {
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: 'file::memory:',
    ...env,
  };

  return {
    module: TestConfigModule,
    providers: [{ provide: ConfigService, useValue: new ConfigService<Env>(validateEnv(testEnv)) }],
    exports: [ConfigService],
  };
}

/** A search context that is never aborted. */
export function searchContext(signal: AbortSignal = new AbortController().signal): SearchContext {
  return { signal };
}
