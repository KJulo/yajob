import { readFileSync, readlinkSync } from 'node:fs';
import { hostname } from 'node:os';

import { Logger } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { type FullJob, jobSource, type JobSourceMetadata, type SearchQuery } from '@yajob/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { applyMigrations } from '../../../../test/database.js';
import {
  fakeJob,
  FakeJobProvider,
  type FakeJobSourceOptions,
  fakeListing,
  testConfigModule,
} from '../../../../test/fake-job-provider.js';
import { DatabaseModule, PrismaService } from '../../../database/index.js';
import { canonicalJobUrlKey } from '../../../http/index.js';
import { JobOfferStore } from '../deduplication/job-offer.store.js';
import {
  type JobProvider,
  type JobSearch,
  SEARCH_COMPLETE,
  searchStopped,
  type SinglePhaseJobProvider,
} from '../providers/job-provider.js';
import { JobProviderError, UnknownJobSourceError } from '../providers/job-provider.errors.js';
import { JobProviderRegistry } from '../providers/job-provider.registry.js';
import { InvalidScrapeOverridesError, ScrapeRunService } from './scrape-run.service.js';
import { ScrapeRunLateStartError, ScrapeRunStore } from './scrape-run.store.js';
import * as searchProfileModule from './search-profile.js';
import { InvalidSearchProfileError, SearchProfileNotFoundError } from './search-profile.js';

vi.mock('node:timers/promises', () => ({ setTimeout: vi.fn().mockResolvedValue(undefined) }));

/** A registry with a fixed list of providers, all enabled, so tests pick exactly what runs. */
function stubRegistry(providers: readonly JobProvider[]) {
  return {
    enabledProviders: () => [...providers],
    resolve: (source: string) => {
      const provider = providers.find(({ metadata }) => metadata.source === source);
      if (provider === undefined) {
        throw new UnknownJobSourceError(
          source,
          providers.map(({ metadata }) => metadata.source),
        );
      }
      return provider;
    },
  };
}

function fakeProvider(options: FakeJobSourceOptions): FakeJobProvider {
  return new FakeJobProvider(options);
}

/** A single-phase provider whose `search()` throws before returning a generator. */
class ExplodingProvider implements SinglePhaseJobProvider {
  readonly metadata: JobSourceMetadata = {
    source: jobSource('exploding'),
    displayName: 'Exploding',
    url: 'https://exploding.example',
    restriction: null,
    serverFilters: [],
    staleAfterHours: null,
  };

  search(): JobSearch<FullJob> {
    throw new Error('provider bug');
  }
}

/** A single-phase provider that aborts the scrape after yielding its first job. */
class AbortingProvider implements SinglePhaseJobProvider {
  readonly metadata: JobSourceMetadata = {
    source: jobSource('aborting'),
    displayName: 'Aborting',
    url: 'https://aborting.example',
    restriction: null,
    serverFilters: [],
    staleAfterHours: null,
  };

  constructor(private readonly controller: AbortController) {}

  async *search(_query: SearchQuery, context: { signal: AbortSignal }): JobSearch<FullJob> {
    yield fakeJob('aborting', { externalId: 'aborting-1' });
    this.controller.abort();
    await Promise.resolve();
    context.signal.throwIfAborted();
    return SEARCH_COMPLETE;
  }
}

function hasProcessIdentity(): boolean {
  try {
    const stat = readFileSync(`/proc/${String(process.pid)}/stat`, 'utf8');
    const start = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
    const boot = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
    const ns = readlinkSync('/proc/self/ns/pid').trim();
    return (
      /^[0-9a-f-]{36}$/i.test(boot) &&
      /^pid:\[[0-9]+\]$/.test(ns) &&
      start !== undefined &&
      /^[0-9]+$/.test(start)
    );
  } catch {
    return false;
  }
}

describe('ScrapeRunService', () => {
  let moduleRef: TestingModule | undefined;
  let prisma: PrismaService;
  let profileId: string;

  /** Boots the service with these providers on a fresh in-memory database. */
  async function boot(providers: readonly JobProvider[]): Promise<ScrapeRunService> {
    moduleRef = await Test.createTestingModule({
      imports: [testConfigModule(), DatabaseModule],
      providers: [
        JobOfferStore,
        ScrapeRunStore,
        ScrapeRunService,
        { provide: JobProviderRegistry, useValue: stubRegistry(providers) },
      ],
    }).compile();
    await moduleRef.init();
    prisma = moduleRef.get(PrismaService);
    await applyMigrations(prisma);
    const profile = await prisma.searchProfile.create({
      data: {
        name: 'Frontend',
        includeKeywords: ['Frontend Developer'],
        excludeKeywords: [],
        location: null,
        workModes: [],
      },
    });
    profileId = profile.id;
    return moduleRef.get(ScrapeRunService);
  }

  beforeEach(() => {
    moduleRef = undefined;
  });

  afterEach(async () => {
    await moduleRef?.close();
  });

  it('repairs stale canonical URLs before a scrape and tolerates a failed pass', async () => {
    const service = await boot([fakeProvider({ source: 'one' })]);
    const store = moduleRef?.get(JobOfferStore);
    if (store === undefined) throw new Error('Missing store');
    await prisma.jobOffer.create({
      data: {
        id: 'legacy',
        source: 'old',
        externalId: 'old',
        url: 'https://example.test/jobs/1?utm_x=y',
        title: 'Title',
        company: 'Company',
      },
    });
    const result = await service.scrape(profileId);
    expect(result.runs[0]?.status).toBe('succeeded');
    expect(
      (await prisma.jobOffer.findUniqueOrThrow({ where: { id: 'legacy' } })).canonicalUrl,
    ).toBe(canonicalJobUrlKey('https://example.test/jobs/1'));
    const repair = vi.spyOn(store, 'repairCanonicalUrls').mockRejectedValueOnce(new Error('busy'));
    expect((await service.scrape(profileId)).runs[0]?.status).toBe('succeeded');
    expect(repair).toHaveBeenCalledTimes(1);
  });

  it('recovers a dead local owner without closing live, remote, or unknown owners', async () => {
    const service = await boot([]);
    const create = (ownerPid: number | null, ownerHostname: string | null) =>
      prisma.scrapeRun.create({
        data: { source: 'test', ownerPid, ownerHostname },
      });
    const dead = await create(2147483647, hostname());
    const store = moduleRef?.get(ScrapeRunStore);
    if (store === undefined) throw new Error('Missing store');
    const live = await prisma.scrapeRun.findUniqueOrThrow({
      where: { id: await store.start('live', null, new Date()) },
    });
    const remote = await create(2147483647, 'another-host');
    const unknown = await create(null, null);
    await service.scrape(profileId);
    const recovered = await prisma.scrapeRun.findUniqueOrThrow({ where: { id: dead.id } });
    expect(recovered).toMatchObject({
      status: 'failed',
      errorMessage: 'Scrape owner process no longer exists',
    });
    expect(recovered.finishedAt).toBeInstanceOf(Date);
    for (const run of [live, remote, unknown]) {
      expect(await prisma.scrapeRun.findUniqueOrThrow({ where: { id: run.id } })).toMatchObject({
        status: 'running',
        finishedAt: null,
      });
    }
  });

  it('recovers old runs regardless of ownership and allows the real owner to finish', async () => {
    const service = await boot([]);
    const store = moduleRef?.get(ScrapeRunStore);
    if (store === undefined) throw new Error('Missing store');
    const startedAt = new Date(Date.now() - 13 * 60 * 60 * 1000);
    const oldRuns = await Promise.all([
      prisma.scrapeRun.create({ data: { source: 'legacy', startedAt } }),
      prisma.scrapeRun.create({
        data: { source: 'live', startedAt, ownerPid: process.pid, ownerHostname: hostname() },
      }),
      prisma.scrapeRun.create({
        data: { source: 'remote', startedAt, ownerPid: 1, ownerHostname: 'other' },
      }),
    ]);
    await service.scrape(profileId);
    for (const run of oldRuns) {
      const recovered = await prisma.scrapeRun.findUniqueOrThrow({ where: { id: run.id } });
      expect(recovered).toMatchObject({
        status: 'failed',
        errorMessage: 'Scrape run exceeded the 12-hour recovery limit',
      });
      expect(recovered.finishedAt).toBeInstanceOf(Date);
    }
    const run = oldRuns[1];
    const finishedAt = new Date();
    await store.finish(
      run.id,
      {
        status: 'succeeded',
        found: 3,
        inserted: 2,
        updated: 1,
        gone: 0,
        errors: 0,
        errorMessage: null,
      },
      finishedAt,
    );
    expect(await prisma.scrapeRun.findUniqueOrThrow({ where: { id: run.id } })).toMatchObject({
      status: 'succeeded',
      found: 3,
      inserted: 2,
      updated: 1,
      finishedAt,
      errorMessage: null,
    });
  });

  it('continues scraping if stale recovery fails and skips recovery when aborted', async () => {
    const service = await boot([fakeProvider({ source: 'one' })]);
    const store = moduleRef?.get(ScrapeRunStore);
    if (store === undefined) throw new Error('Missing store');
    const recover = vi.spyOn(store, 'recoverStale').mockRejectedValue(new Error('database busy'));
    expect((await service.scrape(profileId)).runs[0]?.status).toBe('succeeded');
    const controller = new AbortController();
    controller.abort();
    await service.scrape(profileId, { signal: controller.signal });
    expect(recover).toHaveBeenCalledOnce();
  });

  it('forced cleanup marks all current process runs but leaves other owners alone', async () => {
    await boot([]);
    const store = moduleRef?.get(ScrapeRunStore);
    if (store === undefined) throw new Error('Missing store');
    const first = await store.start('first', null, new Date());
    const second = await store.start('second', null, new Date());
    const other = await prisma.scrapeRun.create({
      data: { source: 'other', ownerPid: process.pid, ownerHostname: 'other' },
    });
    const reused = await prisma.scrapeRun.create({
      data: {
        source: 'reused',
        ownerPid: process.pid,
        ownerHostname: `${hostname()}\nold-process`,
      },
    });
    const legacy = await prisma.scrapeRun.create({
      data: { source: 'legacy', ownerPid: process.pid, ownerHostname: hostname() },
    });
    const fallback = await prisma.scrapeRun.create({
      data: {
        source: 'fallback',
        ownerPid: process.pid,
        ownerHostname: `${hostname()}\nlocal:other`,
      },
    });
    await store.failInterrupted();
    for (const id of [first, second]) {
      expect(await prisma.scrapeRun.findUniqueOrThrow({ where: { id } })).toMatchObject({
        status: 'failed',
        errorMessage: 'Interrupted (forced exit)',
      });
    }
    expect((await prisma.scrapeRun.findUniqueOrThrow({ where: { id: other.id } })).status).toBe(
      'running',
    );
    expect((await prisma.scrapeRun.findUniqueOrThrow({ where: { id: reused.id } })).status).toBe(
      'running',
    );
    await store.recoverStale();
    for (const run of [other, reused, legacy, fallback]) {
      expect((await prisma.scrapeRun.findUniqueOrThrow({ where: { id: run.id } })).status).toBe(
        'running',
      );
    }
  });

  it.runIf(hasProcessIdentity())('recovers readable Linux identities', async () => {
    await boot([]);
    const store = moduleRef?.get(ScrapeRunStore);
    if (store === undefined) throw new Error('Missing store');
    const first = await store.start('first', null, new Date());
    const firstRun = await prisma.scrapeRun.findUniqueOrThrow({ where: { id: first } });
    const parts = /^(.+\n)([0-9a-f-]{36}):(pid:\[[0-9]+\]):([0-9]+)$/i.exec(
      firstRun.ownerHostname ?? '',
    );
    if (parts === null) throw new Error('Missing process identity');
    const otherBoot = await prisma.scrapeRun.create({
      data: {
        source: 'other-boot',
        ownerPid: process.pid,
        ownerHostname: `${parts[1] ?? ''}00000000-0000-0000-0000-000000000000:${parts[3] ?? ''}:1`,
      },
    });
    const otherBootOtherNamespace = await prisma.scrapeRun.create({
      data: {
        source: 'other-boot-other-namespace',
        ownerPid: process.pid,
        ownerHostname: `${parts[1] ?? ''}00000000-0000-0000-0000-000000000000:pid:[0]:1`,
      },
    });
    const otherNamespace = await prisma.scrapeRun.create({
      data: {
        source: 'other-namespace',
        ownerPid: 2147483647,
        ownerHostname: `${parts[1] ?? ''}${parts[2] ?? ''}:pid:[0]:${String(BigInt(parts[4] ?? '0') + 1n)}`,
      },
    });
    const oldIdentity = await prisma.scrapeRun.create({
      data: {
        source: 'old-identity',
        ownerPid: process.pid,
        ownerHostname: `${parts[1] ?? ''}${parts[2] ?? ''}:${parts[3] ?? ''}:${String(BigInt(parts[4] ?? '0') + 1n)}`,
      },
    });

    const dead = await prisma.scrapeRun.create({
      data: { source: 'dead', ownerPid: 2147483647, ownerHostname: firstRun.ownerHostname },
    });
    const originalKill = process.kill.bind(process);
    const kill = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      if (pid === process.pid)
        throw Object.assign(new Error('permission denied'), { code: 'EPERM' });
      return originalKill(pid, signal);
    });
    try {
      await store.recoverStale();
    } finally {
      kill.mockRestore();
    }
    for (const run of [otherBoot, otherBootOtherNamespace, oldIdentity, dead]) {
      expect((await prisma.scrapeRun.findUniqueOrThrow({ where: { id: run.id } })).status).toBe(
        'failed',
      );
    }
    expect(
      (await prisma.scrapeRun.findUniqueOrThrow({ where: { id: otherNamespace.id } })).status,
    ).toBe('running');
    expect((await prisma.scrapeRun.findUniqueOrThrow({ where: { id: first } })).status).toBe(
      'running',
    );
    const reusedAfterSuccessfulProbe = await prisma.scrapeRun.create({
      data: {
        source: 'reused-after-successful-probe',
        ownerPid: process.pid,
        ownerHostname: oldIdentity.ownerHostname,
      },
    });
    expect(process.kill(process.pid, 0)).toBe(true);
    await store.recoverStale();
    expect(
      (await prisma.scrapeRun.findUniqueOrThrow({ where: { id: reusedAfterSuccessfulProbe.id } }))
        .status,
    ).toBe('failed');
  });

  it('does not recover a differently cased hostname matched by SQLite LIKE', async (ctx) => {
    await boot([]);
    const store = moduleRef?.get(ScrapeRunStore);
    if (store === undefined) throw new Error('Missing store');
    const host = hostname();
    const different = host.replace(/[a-z]/i, (letter) =>
      letter === letter.toUpperCase() ? letter.toLowerCase() : letter.toUpperCase(),
    );
    if (different === host) ctx.skip();
    const remote = await prisma.scrapeRun.create({
      data: { source: 'remote', ownerPid: process.pid, ownerHostname: `${different}\nold-process` },
    });
    await store.recoverStale();
    expect((await prisma.scrapeRun.findUniqueOrThrow({ where: { id: remote.id } })).status).toBe(
      'running',
    );
  });

  it('continues recovering after an unexpected process check error', async () => {
    await boot([]);
    const store = moduleRef?.get(ScrapeRunStore);
    if (store === undefined) throw new Error('Missing store');
    const unknown = await prisma.scrapeRun.create({
      data: { source: 'unknown', ownerPid: 400001, ownerHostname: hostname() },
    });
    const dead = await prisma.scrapeRun.create({
      data: { source: 'dead', ownerPid: 400002, ownerHostname: hostname() },
    });
    const kill = vi.spyOn(process, 'kill').mockImplementation((pid) => {
      throw Object.assign(new Error('check failed'), { code: pid === 400001 ? 'EIO' : 'ESRCH' });
    });
    try {
      await store.recoverStale();
      expect((await prisma.scrapeRun.findUniqueOrThrow({ where: { id: unknown.id } })).status).toBe(
        'running',
      );
      expect((await prisma.scrapeRun.findUniqueOrThrow({ where: { id: dead.id } })).status).toBe(
        'failed',
      );
    } finally {
      kill.mockRestore();
    }
  });

  it('cleans immediately, rejects later starts, and cleans again after a pending start', async () => {
    let resolveStart: (value: { id: string }) => void = () => undefined;
    const start = new Promise<{ id: string }>((resolve) => {
      resolveStart = resolve;
    });
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const store = new ScrapeRunStore({
      scrapeRun: { create: () => start, updateMany },
    } as unknown as PrismaService);
    const starting = store.start('test', null, new Date());
    const cleanup = store.failInterrupted();
    await Promise.resolve();
    expect(updateMany).toHaveBeenCalledOnce();
    await expect(store.start('late', null, new Date())).rejects.toBeInstanceOf(
      ScrapeRunLateStartError,
    );
    resolveStart({ id: 'run' });
    await expect(starting).rejects.toBeInstanceOf(ScrapeRunLateStartError);
    await cleanup;
    expect(updateMany).toHaveBeenCalledTimes(3);
    expect(updateMany.mock.calls[1]?.[0]).toMatchObject({
      where: { id: 'run', status: 'running' },
    });
    expect(updateMany.mock.calls[2]?.[0]).toMatchObject({
      where: { id: { notIn: ['run'] }, status: 'running' },
    });
    await expect(store.start('after', null, new Date())).rejects.toBeInstanceOf(
      ScrapeRunLateStartError,
    );
  });

  it('bounds the wait for a stuck start and marks the late run failed only once', async () => {
    vi.useFakeTimers();
    try {
      const updateMany = vi.fn().mockResolvedValue({ count: 1 });
      let resolveStart: (value: { id: string }) => void = () => undefined;
      const start = new Promise<{ id: string }>((resolve) => {
        resolveStart = resolve;
      });
      const store = new ScrapeRunStore({
        scrapeRun: { create: () => start, updateMany },
      } as unknown as PrismaService);
      const starting = store.start('test', null, new Date());
      const cleanup = store.failInterrupted();
      await vi.advanceTimersByTimeAsync(300);
      await cleanup;
      expect(updateMany).toHaveBeenCalledTimes(2);
      resolveStart({ id: 'late-run' });
      await expect(starting).rejects.toBeInstanceOf(ScrapeRunLateStartError);
      await vi.runAllTimersAsync();
      expect(updateMany).toHaveBeenCalledTimes(3);
      expect(updateMany.mock.calls[2]?.[0]).toMatchObject({
        where: { id: 'late-run', status: 'running' },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects a late start even when its individual cleanup fails', async () => {
    let resolveStart: (value: { id: string }) => void = () => undefined;
    const start = new Promise<{ id: string }>((resolve) => {
      resolveStart = resolve;
    });
    const updateMany = vi
      .fn()
      .mockImplementation((args: { where?: { id?: unknown } }) =>
        args.where?.id === 'late'
          ? Promise.reject(new Error('busy'))
          : Promise.resolve({ count: 1 }),
      );
    const store = new ScrapeRunStore({
      scrapeRun: { create: () => start, updateMany },
    } as unknown as PrismaService);
    const starting = store.start('test', null, new Date());
    const cleanup = store.failInterrupted();
    await Promise.resolve();
    resolveStart({ id: 'late' });
    await expect(starting).rejects.toBeInstanceOf(ScrapeRunLateStartError);
    await cleanup;
    expect(updateMany).toHaveBeenCalledTimes(3);
    expect(updateMany.mock.calls[1]?.[0]).toMatchObject({
      where: { id: 'late', status: 'running' },
    });
    expect(updateMany.mock.calls[2]?.[0]).toMatchObject({
      where: { status: 'running' },
    });
    expect(
      (updateMany.mock.calls[2]?.[0] as { where?: { id?: unknown } }).where?.id,
    ).toBeUndefined();
  });

  it('logs late-start rejections during forced cleanup at warn level without calling the source failed', async () => {
    const service = await boot([fakeProvider({ source: 'one' })]);
    await service.failInterrupted();
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    const [run] = (await service.scrape(profileId)).runs;

    expect(run?.runId).toBeNull();
    expect(run?.status).toBe('failed');
    expect(run?.errors).toBe(0);
    expect(run?.outcome).toMatchObject({ complete: false, reason: 'aborted' });
    expect(run?.errorMessage).toBe('Interrupted (forced exit): source did not start');
    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledWith(
      'Scrape run of "one" did not start: Cannot start a run during forced cleanup',
    );
  });

  it('retries forced cleanup after an initial failure and rethrows only if both fail', async () => {
    let resolveStart: (value: { id: string }) => void = () => undefined;
    const start = new Promise<{ id: string }>((resolve) => {
      resolveStart = resolve;
    });
    const updateMany = vi
      .fn()
      .mockRejectedValueOnce(new Error('busy'))
      .mockResolvedValueOnce({ count: 1 });
    const store = new ScrapeRunStore({
      scrapeRun: { create: () => start, updateMany },
    } as unknown as PrismaService);
    const starting = store.start('test', null, new Date());
    const cleanup = store.failInterrupted();
    await Promise.resolve();
    await Promise.resolve();
    expect(updateMany).toHaveBeenCalledOnce();
    resolveStart({ id: 'run' });
    await expect(starting).rejects.toThrow('forced cleanup');
    await expect(cleanup).resolves.toBeUndefined();
    expect(updateMany).toHaveBeenCalledTimes(3);

    const failing = vi
      .fn()
      .mockRejectedValueOnce(new Error('busy-1'))
      .mockRejectedValueOnce(new Error('busy-2'));
    const store2 = new ScrapeRunStore({
      scrapeRun: { create: () => Promise.resolve({ id: 'run' }), updateMany: failing },
    } as unknown as PrismaService);
    await expect(store2.failInterrupted()).rejects.toThrow('busy-2');
    expect(failing).toHaveBeenCalledTimes(2);

    const secondFailing = vi
      .fn()
      .mockResolvedValueOnce({ count: 1 })
      .mockRejectedValueOnce(new Error('busy-after'));
    const store3 = new ScrapeRunStore({
      scrapeRun: { create: () => Promise.resolve({ id: 'run' }), updateMany: secondFailing },
    } as unknown as PrismaService);
    await expect(store3.failInterrupted()).resolves.toBeUndefined();
    expect(secondFailing).toHaveBeenCalledTimes(2);
  });

  it('runs every enabled source when none are named', async () => {
    const service = await boot([fakeProvider({ source: 'one' }), fakeProvider({ source: 'two' })]);

    const result = await service.scrape(profileId);

    expect(result.runs.map(({ source, status }) => [source, status])).toEqual([
      ['one', 'succeeded'],
      ['two', 'succeeded'],
    ]);
  });

  it('repairs a legacy unpublished root even when the source does not return it', async () => {
    const service = await boot([fakeProvider({ source: 'one', jobs: [] })]);
    const store = moduleRef?.get(JobOfferStore);
    if (store === undefined) throw new Error('Missing store');
    const root = await store.upsert(
      fakeJob('old-source', { externalId: 'root' }),
      new Date('2026-01-01'),
    );
    const live = await store.upsert(
      fakeJob('other-source', { externalId: 'live' }),
      new Date('2026-01-02'),
    );
    await prisma.jobOffer.update({
      where: { id: root.jobOffer.id },
      data: { unpublishedAt: new Date('2026-01-03') },
    });

    const result = await service.scrape(profileId);
    expect(result.runs[0]?.status).toBe('succeeded');
    const rows = await prisma.jobOffer.findMany({ orderBy: { firstSeenAt: 'asc' } });
    expect(rows.map((row) => row.duplicateOfId)).toEqual([live.jobOffer.id, null]);
  });

  it('continues the scrape if legacy group repair fails', async () => {
    const service = await boot([fakeProvider({ source: 'one' })]);
    const store = moduleRef?.get(JobOfferStore);
    if (store === undefined) throw new Error('Missing store');
    const repair = vi
      .spyOn(store, 'repairUnpublishedRoots')
      .mockRejectedValueOnce(new Error('repair failed'));
    const result = await service.scrape(profileId);
    expect(result.runs[0]?.status).toBe('succeeded');
    await service.scrape(profileId);
    expect(repair).toHaveBeenCalledTimes(2);
  });

  it('retries repair after an aborted attempt', async () => {
    const service = await boot([
      fakeProvider({ source: 'one', jobs: [fakeJob('one', { title: 'Different role' })] }),
    ]);
    const store = moduleRef?.get(JobOfferStore);
    if (store === undefined) throw new Error('Missing store');
    const root = await store.upsert(
      fakeJob('old-source', { externalId: 'root' }),
      new Date('2026-01-01'),
    );
    const live = await store.upsert(
      fakeJob('other-source', { externalId: 'live' }),
      new Date('2026-01-02'),
    );
    await prisma.jobOffer.update({
      where: { id: root.jobOffer.id },
      data: { unpublishedAt: new Date('2026-01-03') },
    });
    const controller = new AbortController();
    const repair = vi.spyOn(store, 'repairUnpublishedRoots').mockImplementationOnce(() => {
      controller.abort();
      return Promise.resolve({
        repaired: 0,
        failed: 0,
        stoppedEarly: false,
      });
    });
    await service.scrape(profileId, { signal: controller.signal });
    await service.scrape(profileId);
    expect(repair).toHaveBeenCalledTimes(2);
    expect(
      (await prisma.jobOffer.findUniqueOrThrow({ where: { id: root.jobOffer.id } })).duplicateOfId,
    ).toBe(live.jobOffer.id);
  });

  it('retries repair when groups failed', async () => {
    const service = await boot([fakeProvider({ source: 'one' })]);
    const store = moduleRef?.get(JobOfferStore);
    if (store === undefined) throw new Error('Missing store');
    const repair = vi.spyOn(store, 'repairUnpublishedRoots').mockResolvedValueOnce({
      repaired: 1,
      failed: 1,
      stoppedEarly: false,
    });
    await service.scrape(profileId);
    await service.scrape(profileId);
    await service.scrape(profileId);
    expect(repair).toHaveBeenCalledTimes(2);
  });

  it('caps failed repair attempts per process and stops rescanning after three failed runs', async () => {
    const service = await boot([fakeProvider({ source: 'one', jobs: [] })]);
    const store = moduleRef?.get(JobOfferStore);
    if (store === undefined) throw new Error('Missing store');
    const root = await store.upsert(
      fakeJob('old-source', { externalId: 'root' }),
      new Date('2026-01-01'),
    );
    await store.upsert(fakeJob('other-source', { externalId: 'live' }), new Date('2026-01-02'));
    await prisma.jobOffer.update({
      where: { id: root.jobOffer.id },
      data: { unpublishedAt: new Date('2026-01-03') },
    });
    vi.spyOn(store, 'reconcileGroup').mockRejectedValue(new Error('bad group data'));
    const repair = vi.spyOn(store, 'repairUnpublishedRoots');
    const warn = vi.spyOn(Logger.prototype, 'warn');

    await service.scrape(profileId);
    await service.scrape(profileId);
    await service.scrape(profileId);
    const warningsAfterThird = warn.mock.calls.length;
    await service.scrape(profileId);

    expect(repair).toHaveBeenCalledTimes(3);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('Stopping duplicate group repair after 3 failed passes'),
    );
    expect(warn).toHaveBeenCalledTimes(warningsAfterThird);
    warn.mockRestore();
  });

  it('counts a pass stopped by a retryable group failure toward the same cap', async () => {
    const service = await boot([fakeProvider({ source: 'one', jobs: [] })]);
    const store = moduleRef?.get(JobOfferStore);
    if (store === undefined) throw new Error('Missing store');
    const root = await store.upsert(
      fakeJob('old-source', { externalId: 'root' }),
      new Date('2026-01-01'),
    );
    await store.upsert(fakeJob('other-source', { externalId: 'live' }), new Date('2026-01-02'));
    await prisma.jobOffer.update({
      where: { id: root.jobOffer.id },
      data: { unpublishedAt: new Date('2026-01-03') },
    });
    vi.spyOn(store, 'reconcileGroup').mockRejectedValue(new Error('SQLITE_BUSY'));
    const repair = vi.spyOn(store, 'repairUnpublishedRoots');
    const warn = vi.spyOn(Logger.prototype, 'warn');

    for (let i = 0; i < 4; i++) await service.scrape(profileId);

    expect(repair).toHaveBeenCalledTimes(3);
    expect(warn).toHaveBeenCalledWith(
      'Repaired 0 duplicate groups with unpublished roots, 1 group repairs failed; pass stopped early, remaining groups not attempted',
    );
    expect(warn).toHaveBeenCalledWith(
      'Stopping duplicate group repair after 3 failed passes; remaining groups wait for the next process start',
    );
    expect(
      (await prisma.jobOffer.findUniqueOrThrow({ where: { id: root.jobOffer.id } })).duplicateOfId,
    ).toBeNull();
  });

  it('finishes repair when a candidate query succeeds after a retry', async () => {
    const service = await boot([fakeProvider({ source: 'one', jobs: [] })]);
    const store = moduleRef?.get(JobOfferStore);
    if (store === undefined) throw new Error('Missing store');
    const root = await store.upsert(
      fakeJob('old-source', { externalId: 'root' }),
      new Date('2026-01-01'),
    );
    const live = await store.upsert(
      fakeJob('other-source', { externalId: 'live' }),
      new Date('2026-01-02'),
    );
    await prisma.jobOffer.update({
      where: { id: root.jobOffer.id },
      data: { unpublishedAt: new Date('2026-01-03') },
    });
    const query = vi
      .spyOn(prisma.jobOffer, 'groupBy')
      .mockRejectedValueOnce(new Error('SQLITE_BUSY'));
    const repair = vi.spyOn(store, 'repairUnpublishedRoots');

    await service.scrape(profileId);
    await service.scrape(profileId);

    expect(repair).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledTimes(2);
    expect(await repair.mock.results[0]?.value).toMatchObject({
      repaired: 1,
      failed: 0,
      stoppedEarly: false,
    });
    expect(
      (await prisma.jobOffer.findUniqueOrThrow({ where: { id: root.jobOffer.id } })).duplicateOfId,
    ).toBe(live.jobOffer.id);
  });

  it('counts candidate query failures that outlast their retries toward the cap', async () => {
    const service = await boot([fakeProvider({ source: 'one', jobs: [] })]);
    const store = moduleRef?.get(JobOfferStore);
    if (store === undefined) throw new Error('Missing store');
    const query = vi.spyOn(prisma.jobOffer, 'groupBy').mockRejectedValue(new Error('SQLITE_BUSY'));
    const repair = vi.spyOn(store, 'repairUnpublishedRoots');
    const warn = vi.spyOn(Logger.prototype, 'warn');

    for (let i = 0; i < 4; i++) await service.scrape(profileId);

    expect(repair).toHaveBeenCalledTimes(3);
    expect(query).toHaveBeenCalledTimes(18);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('pass stopped early, remaining groups not attempted'),
    );
  });

  it('caps fatal candidate query failures after three passes', async () => {
    const service = await boot([fakeProvider({ source: 'one', jobs: [] })]);
    const store = moduleRef?.get(JobOfferStore);
    if (store === undefined) throw new Error('Missing store');
    const query = vi
      .spyOn(prisma.jobOffer, 'groupBy')
      .mockRejectedValue(new Error('SQLITE_CORRUPT'));
    const repair = vi.spyOn(store, 'repairUnpublishedRoots');
    const warn = vi.spyOn(Logger.prototype, 'warn');
    for (let i = 0; i < 4; i++) await service.scrape(profileId);
    expect(repair).toHaveBeenCalledTimes(3);
    expect(query).toHaveBeenCalledTimes(3);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('Stopping duplicate group repair after 3 failed passes'),
    );
  });

  it('does not reset the cap when a failed pass repairs groups', async () => {
    const service = await boot([fakeProvider({ source: 'one', jobs: [] })]);
    const store = moduleRef?.get(JobOfferStore);
    if (store === undefined) throw new Error('Missing store');
    const repair = vi
      .spyOn(store, 'repairUnpublishedRoots')
      .mockResolvedValue({ repaired: 0, failed: 1, stoppedEarly: false });
    repair.mockResolvedValueOnce({ repaired: 5, failed: 1, stoppedEarly: false });
    repair.mockResolvedValueOnce({ repaired: 3, failed: 0, stoppedEarly: true });
    for (let i = 0; i < 5; i++) await service.scrape(profileId);
    expect(repair).toHaveBeenCalledTimes(3);
  });

  it('does not count aborted passes toward the cap', async () => {
    const service = await boot([fakeProvider({ source: 'one', jobs: [] })]);
    const store = moduleRef?.get(JobOfferStore);
    if (store === undefined) throw new Error('Missing store');
    const repair = vi
      .spyOn(store, 'repairUnpublishedRoots')
      .mockResolvedValue({ repaired: 0, failed: 1, stoppedEarly: true });
    for (let i = 0; i < 3; i++) {
      const controller = new AbortController();
      repair.mockImplementationOnce(() => {
        controller.abort();
        return Promise.resolve({ repaired: 0, failed: 1, stoppedEarly: true });
      });
      await service.scrape(profileId, { signal: controller.signal });
    }
    for (let i = 0; i < 4; i++) await service.scrape(profileId);
    expect(repair).toHaveBeenCalledTimes(6);
  });

  it('does not warn about an aborted pass that failed nothing', async () => {
    const service = await boot([fakeProvider({ source: 'one', jobs: [] })]);
    const store = moduleRef?.get(JobOfferStore);
    if (store === undefined) throw new Error('Missing store');
    const controller = new AbortController();
    const repair = vi.spyOn(store, 'repairUnpublishedRoots').mockImplementationOnce(() => {
      controller.abort();
      return Promise.resolve({ repaired: 2, failed: 0, stoppedEarly: true });
    });
    const warn = vi.spyOn(Logger.prototype, 'warn');
    const log = vi.spyOn(Logger.prototype, 'log');

    await service.scrape(profileId, { signal: controller.signal });

    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('duplicate group'));
    expect(log).not.toHaveBeenCalledWith(expect.stringContaining('duplicate group'));
    await service.scrape(profileId);
    expect(repair).toHaveBeenCalledTimes(2);
  });

  it('shares a single in-flight repair across concurrent scrapes', async () => {
    const service = await boot([fakeProvider({ source: 'one', jobs: [] })]);
    const store = moduleRef?.get(JobOfferStore);
    const runStore = moduleRef?.get(ScrapeRunStore);
    if (store === undefined || runStore === undefined) throw new Error('Missing store');
    let recovered = 0;
    const recoverStale = runStore.recoverStale.bind(runStore);
    vi.spyOn(runStore, 'recoverStale').mockImplementation(async () => {
      await recoverStale();
      recovered += 1;
    });
    let finishRepair!: (value: { repaired: number; failed: number; stoppedEarly: boolean }) => void;
    const repair = vi.spyOn(store, 'repairUnpublishedRoots').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishRepair = resolve;
        }),
    );

    const first = service.scrape(profileId);
    const second = service.scrape(profileId);
    await vi.waitFor(() => {
      expect(repair).toHaveBeenCalledTimes(1);
      expect(recovered).toBe(2);
    });
    await Promise.resolve();
    finishRepair({
      repaired: 1,
      failed: 0,
      stoppedEarly: false,
    });

    const [resultA, resultB] = await Promise.all([first, second]);
    expect(resultA.runs[0]?.status).toBe('succeeded');
    expect(resultB.runs[0]?.status).toBe('succeeded');
    expect(repair).toHaveBeenCalledTimes(1);
  });

  it('waits for an in-flight reconcile to finish after an abort before scrape resolves', async () => {
    const service = await boot([fakeProvider({ source: 'one', jobs: [] })]);
    const store = moduleRef?.get(JobOfferStore);
    if (store === undefined) throw new Error('Missing store');
    for (const title of ['First title', 'Second title']) {
      const root = await store.upsert(
        fakeJob('old-source', { externalId: title, title }),
        new Date('2026-01-01'),
      );
      await store.upsert(
        fakeJob('other-source', { externalId: title, title }),
        new Date('2026-01-02'),
      );
      await prisma.jobOffer.update({
        where: { id: root.jobOffer.id },
        data: { unpublishedAt: new Date('2026-01-03') },
      });
    }
    let finishReconcile!: () => void;
    const reconcile = store.reconcileGroup.bind(store);
    const reconcileSpy = vi
      .spyOn(store, 'reconcileGroup')
      .mockImplementationOnce(async (fingerprint, tx) => {
        await new Promise<void>((resolve) => {
          finishReconcile = resolve;
        });
        await reconcile(fingerprint, tx);
      });

    const controller = new AbortController();
    let settled = false;
    const scrapePromise = service.scrape(profileId, { signal: controller.signal }).then((res) => {
      settled = true;
      return res;
    });
    await vi.waitFor(() => {
      expect(reconcileSpy).toHaveBeenCalledTimes(1);
    });

    controller.abort();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(settled).toBe(false);

    finishReconcile();
    const result = await scrapePromise;
    expect(result.runs).toEqual([]);
    // Only the in-flight group ran; the second group was skipped between groups.
    expect(reconcileSpy).toHaveBeenCalledTimes(1);
  });

  it('returns an aborted concurrent scrape immediately while keeping shared repair running for others', async () => {
    const service = await boot([fakeProvider({ source: 'one', jobs: [] })]);
    const store = moduleRef?.get(JobOfferStore);
    const runStore = moduleRef?.get(ScrapeRunStore);
    if (store === undefined || runStore === undefined) throw new Error('Missing store');
    let recovered = 0;
    const recoverStale = runStore.recoverStale.bind(runStore);
    vi.spyOn(runStore, 'recoverStale').mockImplementation(async () => {
      await recoverStale();
      recovered += 1;
    });
    const seenSignals: AbortSignal[] = [];
    let finishRepair!: (value: { repaired: number; failed: number; stoppedEarly: boolean }) => void;
    const repair = vi.spyOn(store, 'repairUnpublishedRoots').mockImplementationOnce((signal) => {
      if (signal !== undefined) seenSignals.push(signal);
      return new Promise((resolve) => {
        finishRepair = resolve;
      });
    });

    const controllerA = new AbortController();
    const first = service.scrape(profileId, { signal: controllerA.signal });
    const second = service.scrape(profileId);
    await vi.waitFor(() => {
      expect(repair).toHaveBeenCalledTimes(1);
      expect(recovered).toBe(2);
    });
    await Promise.resolve();

    controllerA.abort();
    // Non-last waiter returns at once while shared repair stays active for the remaining waiter.
    expect((await first).runs).toEqual([]);
    expect(seenSignals[0]?.aborted).toBe(false);

    finishRepair({
      repaired: 1,
      failed: 0,
      stoppedEarly: false,
    });
    const resultB = await second;
    expect(resultB.runs[0]?.status).toBe('succeeded');
    await service.scrape(profileId);
    expect(repair).toHaveBeenCalledTimes(1);
  });

  it('cancels shared repair and awaits completion only on the last waiter to abort', async () => {
    const service = await boot([fakeProvider({ source: 'one', jobs: [] })]);
    const store = moduleRef?.get(JobOfferStore);
    const runStore = moduleRef?.get(ScrapeRunStore);
    if (store === undefined || runStore === undefined) throw new Error('Missing store');
    let recovered = 0;
    const recoverStale = runStore.recoverStale.bind(runStore);
    vi.spyOn(runStore, 'recoverStale').mockImplementation(async () => {
      await recoverStale();
      recovered += 1;
    });
    const seenSignals: AbortSignal[] = [];
    let finishFirst!: (value: { repaired: number; failed: number; stoppedEarly: boolean }) => void;
    const repair = vi.spyOn(store, 'repairUnpublishedRoots').mockImplementationOnce((signal) => {
      if (signal !== undefined) seenSignals.push(signal);
      return new Promise((resolve) => {
        finishFirst = resolve;
      });
    });

    const controllerA = new AbortController();
    const controllerB = new AbortController();
    let secondSettled = false;
    const first = service.scrape(profileId, { signal: controllerA.signal });
    const second = service.scrape(profileId, { signal: controllerB.signal }).then((res) => {
      secondSettled = true;
      return res;
    });
    await vi.waitFor(() => {
      expect(repair).toHaveBeenCalledTimes(1);
      expect(recovered).toBe(2);
    });
    await Promise.resolve();

    controllerA.abort();
    expect((await first).runs).toEqual([]);
    expect(seenSignals[0]?.aborted).toBe(false);

    controllerB.abort();
    expect(seenSignals[0]?.aborted).toBe(true);
    expect(secondSettled).toBe(false);

    const third = service.scrape(profileId);
    await vi.waitFor(() => {
      expect(recovered).toBe(3);
    });
    await Promise.resolve();
    // Last waiter still awaits unwinding repair, and third does not overlap it.
    expect(secondSettled).toBe(false);
    expect(repair).toHaveBeenCalledTimes(1);

    finishFirst({
      repaired: 0,
      failed: 0,
      stoppedEarly: false,
    });
    const [resultB, resultC] = await Promise.all([second, third]);
    expect(resultB.runs).toEqual([]);
    expect(resultC.runs[0]?.status).toBe('succeeded');
    expect(repair).toHaveBeenCalledTimes(2);
  });

  it('aborts a new caller waiting on an already-cancelled repair without waiting for unwind', async () => {
    const service = await boot([fakeProvider({ source: 'one', jobs: [] })]);
    const store = moduleRef?.get(JobOfferStore);
    const runStore = moduleRef?.get(ScrapeRunStore);
    if (store === undefined || runStore === undefined) throw new Error('Missing store');
    let recovered = 0;
    const recoverStale = runStore.recoverStale.bind(runStore);
    vi.spyOn(runStore, 'recoverStale').mockImplementation(async () => {
      await recoverStale();
      recovered += 1;
    });
    let finishFirst!: (value: { repaired: number; failed: number; stoppedEarly: boolean }) => void;
    const repair = vi.spyOn(store, 'repairUnpublishedRoots').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishFirst = resolve;
        }),
    );

    const controllerA = new AbortController();
    let firstSettled = false;
    const first = service.scrape(profileId, { signal: controllerA.signal }).then((res) => {
      firstSettled = true;
      return res;
    });
    await vi.waitFor(() => {
      expect(repair).toHaveBeenCalledTimes(1);
    });
    controllerA.abort();
    expect(firstSettled).toBe(false);

    const controllerB = new AbortController();
    const second = service.scrape(profileId, { signal: controllerB.signal });
    await vi.waitFor(() => {
      expect(recovered).toBe(2);
    });
    await Promise.resolve();

    controllerB.abort();
    // Caller B returns at once while Caller A continues draining the cancelled repair.
    expect((await second).runs).toEqual([]);
    expect(firstSettled).toBe(false);

    finishFirst({
      repaired: 0,
      failed: 0,
      stoppedEarly: false,
    });
    expect((await first).runs).toEqual([]);
    expect(repair).toHaveBeenCalledTimes(1);
  });

  it('runs legacy repair only once across scrapes', async () => {
    const service = await boot([fakeProvider({ source: 'one' })]);
    const store = moduleRef?.get(JobOfferStore);
    if (store === undefined) throw new Error('Missing store');
    const repair = vi.spyOn(store, 'repairUnpublishedRoots');
    await service.scrape(profileId);
    await service.scrape(profileId);
    expect(repair).toHaveBeenCalledTimes(1);
  });

  it('skips repair when already aborted', async () => {
    const service = await boot([fakeProvider({ source: 'one' })]);
    const store = moduleRef?.get(JobOfferStore);
    if (store === undefined) throw new Error('Missing store');
    const repair = vi.spyOn(store, 'repairUnpublishedRoots');
    const controller = new AbortController();
    controller.abort();
    const result = await service.scrape(profileId, { signal: controller.signal });
    expect(repair).not.toHaveBeenCalled();
    expect(result.runs).toEqual([]);
  });

  it('validates stored criteria, overrides, and effective profiles in resolveQuery', async () => {
    const service = await boot([fakeProvider({ source: 'one' })]);
    for (const badLocation of [
      'San\ttiago',
      'Chile\u202e',
      'Chile\u200b',
      'Chile\u2066',
      'San\u2028tiago',
      '\ufeffChile',
      'Chile\u2028',
      'Chile\u2029',
      'Chile\u{e0041}',
    ]) {
      await expect(service.resolveQuery(profileId, { location: badLocation })).rejects.toThrow(
        'The location cannot contain invisible or control characters.',
      );
    }
    for (const badKeyword of [
      'Go\u202eDev',
      'Go\u200bDev',
      'Go\u2069Dev',
      'Go\u2028Dev',
      '\ufeffGo',
      'Go\u2028',
      'Go\u2029',
      'Go\u3164Dev',
    ]) {
      await expect(
        service.resolveQuery(profileId, { includeKeywords: [badKeyword] }),
      ).rejects.toThrow('A keyword cannot contain invisible or control characters.');
    }
    expect(
      (await service.resolveQuery(profileId, { location: 'Chile\t', includeKeywords: ['Go\r'] }))
        .query.location,
    ).toBe('Chile');
    await prisma.searchProfile.update({ where: { id: profileId }, data: { location: 'Chile\t' } });
    expect((await service.resolveQuery(profileId)).query.location).toBe('Chile');
    await prisma.searchProfile.update({
      where: { id: profileId },
      data: { includeKeywords: ['Go\r'], excludeKeywords: ['Intern\n'] },
    });
    const trimmed = await service.resolveQuery(profileId);
    expect(trimmed.profile.includeKeywords).toEqual(['Go']);
    expect(trimmed.profile.excludeKeywords).toEqual(['Intern']);
    expect(trimmed.query.keywords).toContain('go');
    await prisma.searchProfile.update({
      where: { id: profileId },
      data: { includeKeywords: ['Go\tDev'] },
    });
    await expect(service.resolveQuery(profileId)).rejects.toBeInstanceOf(InvalidSearchProfileError);
    // Overriding the broken includeKeywords succeeds and does not mark matches as saved.
    const fixedKeywords = await service.resolveQuery(profileId, { includeKeywords: ['React'] });
    expect(fixedKeywords.profile.includeKeywords).toEqual(['React']);
    expect(fixedKeywords.matchesSaved).toBe(false);
    // Even if the override folds identically to the broken stored keyword, never fall back to it.
    const sameFoldedKeyword = await service.resolveQuery(profileId, {
      includeKeywords: ['Go Dev'],
    });
    expect(sameFoldedKeyword.profile.includeKeywords).toEqual(['Go Dev']);
    expect(sameFoldedKeyword.matchesSaved).toBe(false);
    await prisma.searchProfile.update({
      where: { id: profileId },
      data: { includeKeywords: ['Go'], location: 'San\ttiago' },
    });
    await expect(service.resolveQuery(profileId)).rejects.toBeInstanceOf(InvalidSearchProfileError);
    // Overriding the broken location succeeds (with a new location, a cleaned spelling, or clearing it).
    const fixedLocation = await service.resolveQuery(profileId, { location: 'Chile' });
    expect(fixedLocation.query.location).toBe('Chile');
    expect(fixedLocation.matchesSaved).toBe(false);
    const sameFoldedLocation = await service.resolveQuery(profileId, { location: 'San tiago' });
    expect(sameFoldedLocation.query.location).toBe('San tiago');
    expect(sameFoldedLocation.matchesSaved).toBe(false);
    const clearedLocation = await service.resolveQuery(profileId, { location: '' });
    expect(clearedLocation.query.location).toBeNull();
    expect(clearedLocation.matchesSaved).toBe(false);
    // Overriding a different field still rejects the un-overridden broken location.
    await expect(
      service.resolveQuery(profileId, { includeKeywords: ['React'] }),
    ).rejects.toBeInstanceOf(InvalidSearchProfileError);
    // Pre-existing stored rows with U+200B in name and keywords remain loadable and scrapeable.
    await prisma.searchProfile.update({
      where: { id: profileId },
      data: { name: 'Legacy\u200bName', includeKeywords: ['React\u200b'], location: null },
    });
    const legacy = await service.resolveQuery(profileId);
    expect(legacy.profile.name).toBe('Legacy\u200bName');
    expect(legacy.profile.includeKeywords).toEqual(['React\u200b']);
    expect(legacy.query.keywords).toEqual(['react']);
  });

  it('wraps empty-expansion InvalidSearchProfileError only when include override replaces stored keywords', async () => {
    const service = await boot([fakeProvider({ source: 'one' })]);
    const spy = vi.spyOn(searchProfileModule, 'buildSearchQuery').mockImplementation(() => {
      throw new InvalidSearchProfileError(profileId, 'it has no include keywords.');
    });
    try {
      // Replacing stored keywords -> InvalidScrapeOverridesError.
      await expect(
        service.resolveQuery(profileId, { includeKeywords: ['React'] }),
      ).rejects.toBeInstanceOf(InvalidScrapeOverridesError);
      // Matching stored keywords (matchesSaved is true) -> keeps InvalidSearchProfileError.
      await expect(
        service.resolveQuery(profileId, { includeKeywords: ['frontend developer'] }),
      ).rejects.toBeInstanceOf(InvalidSearchProfileError);
      // Without an includeKeywords override -> keeps InvalidSearchProfileError.
      await expect(service.resolveQuery(profileId)).rejects.toBeInstanceOf(
        InvalidSearchProfileError,
      );
    } finally {
      spy.mockRestore();
    }
  });

  it('passes the expanded profile query to every provider', async () => {
    const provider = fakeProvider({ source: 'one' });
    const service = await boot([provider]);

    await service.scrape(profileId);

    expect(provider.queries).toHaveLength(1);
    expect(provider.queries[0]).toMatchObject({
      location: null,
      workModes: [],
      postedWithinDays: null,
    });
    expect(provider.queries[0]?.keywords).toEqual(
      expect.arrayContaining(['frontend developer', 'front end developer', 'frontend engineer']),
    );
  });

  it('rejects an unknown source before starting any run', async () => {
    const service = await boot([fakeProvider({ source: 'one' })]);

    await expect(service.scrape(profileId, { sources: ['one', 'nope'] })).rejects.toBeInstanceOf(
      UnknownJobSourceError,
    );
    expect(await prisma.scrapeRun.count()).toBe(0);
  });

  it('rejects a missing profile and a profile without keywords', async () => {
    const service = await boot([fakeProvider({ source: 'one' })]);
    const empty = await prisma.searchProfile.create({
      data: { name: 'Empty', includeKeywords: [], excludeKeywords: [], workModes: [] },
    });
    const broken = await prisma.searchProfile.create({
      data: { name: 'Broken', includeKeywords: 'react', excludeKeywords: [], workModes: [] },
    });

    await expect(service.scrape('missing')).rejects.toBeInstanceOf(SearchProfileNotFoundError);
    await expect(service.scrape(empty.id)).rejects.toBeInstanceOf(InvalidSearchProfileError);
    await expect(service.scrape(broken.id)).rejects.toBeInstanceOf(InvalidSearchProfileError);
    expect(await prisma.scrapeRun.count()).toBe(0);
  });

  it('fails only the run of a provider that throws, and keeps going', async () => {
    const service = await boot([new ExplodingProvider(), fakeProvider({ source: 'one' })]);

    const result = await service.scrape(profileId);

    expect(result.runs.map(({ source, status }) => [source, status])).toEqual([
      ['exploding', 'failed'],
      ['one', 'succeeded'],
    ]);
    const failed = await prisma.scrapeRun.findFirstOrThrow({ where: { source: 'exploding' } });
    expect(failed).toMatchObject({
      status: 'failed',
      errors: 1,
      errorMessage: 'Search stopped (error): provider bug',
    });
    expect(failed.finishedAt).not.toBeNull();
  });

  it('marks a budget stop as partial without counting an error', async () => {
    const service = await boot([fakeProvider({ source: 'one', end: searchStopped('budget') })]);

    const [run] = (await service.scrape(profileId)).runs;

    expect(run).toMatchObject({
      status: 'partial',
      found: 1,
      inserted: 1,
      errors: 0,
      errorMessage: 'Stopped early: the source request budget ran out.',
    });
  });

  it('counts an invalid job as an error and stores the valid ones', async () => {
    const invalid = { ...fakeJob('one', { externalId: 'bad' }), url: 'not a url' };
    const service = await boot([
      fakeProvider({ source: 'one', jobs: [invalid, fakeJob('one', { externalId: 'good' })] }),
    ]);

    const [run] = (await service.scrape(profileId)).runs;

    expect(run).toMatchObject({ status: 'partial', found: 2, inserted: 1, errors: 1 });
    expect(run?.errorMessage).toMatch(/^Invalid search result one:bad: url /);
    expect(await prisma.jobOffer.findMany({ select: { externalId: true } })).toEqual([
      { externalId: 'good' },
    ]);
  });

  it('counts a job that cannot be stored as an error and keeps going', async () => {
    const service = await boot([
      fakeProvider({
        source: 'one',
        jobs: [fakeJob('one', { externalId: 'a' }), fakeJob('one', { externalId: 'b' })],
      }),
    ]);
    const store = moduleRef?.get(JobOfferStore);
    if (store === undefined) throw new Error('not booted');
    vi.spyOn(store, 'upsert').mockRejectedValueOnce(new Error('disk full'));

    const [run] = (await service.scrape(profileId)).runs;

    expect(run).toMatchObject({
      status: 'partial',
      found: 2,
      matched: 2,
      inserted: 1,
      errors: 1,
      errorMessage: 'Could not store one:a: disk full',
    });
  });

  it('stores the listing when a detail fetch fails and stops fetching after a rate limit', async () => {
    const [a, b, c] = ['a', 'b', 'c'].map((id) => fakeJob('two', { externalId: id }));
    if (a === undefined || b === undefined || c === undefined) throw new Error('unreachable');
    const provider = fakeProvider({
      source: 'two',
      jobs: [a, b, c].map(fakeListing),
      details: { b, c },
      detailErrors: {
        a: new JobProviderError(jobSource('two'), 'rate_limited', 'HTTP 429'),
      },
    });
    const service = await boot([provider]);

    const [run] = (await service.scrape(profileId)).runs;

    expect(provider.detailRequests).toEqual(['a']);
    expect(run).toMatchObject({ status: 'partial', inserted: 3, errors: 1, detailsFetched: 0 });
    expect(run?.errorMessage).toBe(
      'Could not fetch the detail of two:a: two: HTTP 429; Detail fetches stopped for the rest of the run (rate_limited).',
    );
    const stored = await prisma.jobOffer.findMany({
      select: { externalId: true, detailFetchedAt: true, description: true },
      orderBy: { externalId: 'asc' },
    });
    expect(stored.every((row) => row.detailFetchedAt === null && row.description === null)).toBe(
      true,
    );
  });

  it('fetches the detail of a stored listing later and unpublishes it when it is gone', async () => {
    const job = fakeJob('two', { externalId: 'a' });
    const failing = fakeProvider({
      source: 'two',
      jobs: [fakeListing(job)],
      detailErrors: { a: new JobProviderError(jobSource('two'), 'transient', 'timeout') },
    });
    const service = await boot([failing]);
    await service.scrape(profileId);
    expect(await prisma.jobOffer.count()).toBe(1);

    // Same source, next run: the listing is stored without detail, so it is fetched again.
    const gone = fakeProvider({ source: 'two', jobs: [fakeListing(job)], details: {} });
    const registry = moduleRef?.get(JobProviderRegistry);
    if (registry === undefined) throw new Error('not booted');
    vi.spyOn(registry, 'enabledProviders').mockReturnValue([gone]);

    const [run] = (await service.scrape(profileId)).runs;

    expect(gone.detailRequests).toEqual(['a']);
    expect(run).toMatchObject({
      status: 'succeeded',
      detailsFetched: 1,
      unpublished: 1,
      inserted: 0,
      updated: 0,
    });
    const row = await prisma.jobOffer.findFirstOrThrow();
    expect(row.unpublishedAt).toEqual(
      (await prisma.scrapeRun.findFirstOrThrow({ orderBy: { startedAt: 'desc' } })).startedAt,
    );
  });

  it('matches description-only keywords and keeps the match on later runs', async () => {
    const job = fakeJob('two', {
      title: 'Software Engineer',
      tags: [],
      description: { html: '<p>Frontend Developer</p>', text: null },
    });
    const provider = fakeProvider({
      source: 'two',
      jobs: [fakeListing(job)],
      details: { 'job-1': job },
    });
    const service = await boot([provider]);

    const [first] = (await service.scrape(profileId)).runs;
    const before = await prisma.jobOfferMatch.findFirstOrThrow();
    const [second] = (await service.scrape(profileId)).runs;
    const after = await prisma.jobOfferMatch.findFirstOrThrow();

    expect(provider.detailRequests).toEqual(['job-1']);
    expect(first).toMatchObject({ matched: 1, detailsFetched: 1 });
    expect(second).toMatchObject({ matched: 1, detailsFetched: 0 });
    expect(before.matchedKeywords).toEqual(['Frontend Developer']);
    expect(after.matchedKeywords).toEqual(before.matchedKeywords);
    expect(after.relevanceScore).toBe(before.relevanceScore);
  });

  it('preserves description keyword results when the listing title also matches', async () => {
    const job = fakeJob('two', { description: { html: '<p>TypeScript</p>', text: null } });
    const provider = fakeProvider({
      source: 'two',
      jobs: [fakeListing(job)],
      details: { 'job-1': job },
    });
    const service = await boot([provider]);
    await prisma.searchProfile.update({
      where: { id: profileId },
      data: { includeKeywords: ['Frontend Developer', 'TypeScript'] },
    });
    await service.scrape(profileId);
    const before = await prisma.jobOfferMatch.findFirstOrThrow();
    await service.scrape(profileId);
    const after = await prisma.jobOfferMatch.findFirstOrThrow();
    expect(before.matchedKeywords).toEqual(['Frontend Developer', 'TypeScript']);
    expect(after.matchedKeywords).toEqual(before.matchedKeywords);
    expect(after.relevanceScore).toBe(before.relevanceScore);
    expect(provider.detailRequests).toEqual(['job-1']);
  });

  it('retains fetched detail for rejected jobs and can match another profile later', async () => {
    const job = fakeJob('two', {
      title: 'Accountant',
      tags: [],
      description: { html: '<p>Finance</p>', text: null },
    });
    const provider = fakeProvider({
      source: 'two',
      jobs: [fakeListing(job)],
      details: { 'job-1': job },
    });
    const service = await boot([provider]);

    const [first] = (await service.scrape(profileId)).runs;
    const [second] = (await service.scrape(profileId)).runs;
    expect(first?.rejected.keywords).toBe(1);
    expect(second?.rejected.keywords).toBe(1);
    expect(provider.detailRequests).toEqual(['job-1']);
    expect(await prisma.jobOfferMatch.count()).toBe(0);
    const other = await prisma.searchProfile.create({
      data: { name: 'Finance', includeKeywords: ['Finance'], excludeKeywords: [], workModes: [] },
    });
    expect((await service.scrape(other.id)).runs[0]?.matched).toBe(1);
    expect(provider.detailRequests).toEqual(['job-1']);
  });

  it('does not recheck recently unpublished postings', async () => {
    const job = fakeJob('two');
    const provider = fakeProvider({ source: 'two', jobs: [fakeListing(job)], details: {} });
    const service = await boot([provider]);
    const [first] = (await service.scrape(profileId)).runs;
    const [second] = (await service.scrape(profileId)).runs;
    expect(first).toMatchObject({ gone: 1, unpublished: 1, detailsFetched: 1 });
    expect(second).toMatchObject({ gone: 1, unpublished: 0, detailsFetched: 0 });
    expect(provider.detailRequests).toEqual(['job-1']);
    expect((await prisma.scrapeRun.findMany()).every((run) => run.gone === 1)).toBe(true);
    expect((await prisma.jobOffer.findFirstOrThrow()).unpublishedAt).not.toBeNull();
  });

  it('renews the cooldown when an old unpublished posting is still gone', async () => {
    const job = fakeJob('two');
    const provider = fakeProvider({ source: 'two', jobs: [fakeListing(job)], details: {} });
    const service = await boot([provider]);
    await service.scrape(profileId);
    await prisma.jobOffer.updateMany({ data: { unpublishedCheckedAt: new Date(0) } });
    expect((await service.scrape(profileId)).runs[0]).toMatchObject({ gone: 1, detailsFetched: 1 });
    expect((await service.scrape(profileId)).runs[0]).toMatchObject({ gone: 1, detailsFetched: 0 });
    expect(provider.detailRequests).toEqual(['job-1', 'job-1']);
  });

  it('republishes a previously gone posting when its detail returns', async () => {
    const job = fakeJob('two');
    const gone = fakeProvider({ source: 'two', jobs: [fakeListing(job)], details: {} });
    const service = await boot([gone]);
    await service.scrape(profileId);
    await prisma.jobOffer.updateMany({ data: { unpublishedCheckedAt: new Date(0) } });
    const back = fakeProvider({
      source: 'two',
      jobs: [fakeListing(job)],
      details: { 'job-1': job },
    });
    const registry = moduleRef?.get(JobProviderRegistry);
    if (registry === undefined) throw new Error('not booted');
    vi.spyOn(registry, 'enabledProviders').mockReturnValue([back]);
    expect((await service.scrape(profileId)).runs[0]).toMatchObject({ matched: 1, gone: 0 });
    expect(back.detailRequests).toEqual(['job-1']);
    expect((await prisma.jobOffer.findFirstOrThrow()).unpublishedAt).toBeNull();
  });

  it('does not count a failed old unpublished recheck as gone', async () => {
    const job = fakeJob('two');
    const gone = fakeProvider({ source: 'two', jobs: [fakeListing(job)], details: {} });
    const service = await boot([gone]);
    await service.scrape(profileId);
    await prisma.jobOffer.updateMany({ data: { unpublishedCheckedAt: new Date(0) } });
    const failing = fakeProvider({
      source: 'two',
      jobs: [fakeListing(job)],
      detailErrors: { 'job-1': new Error('timeout') },
    });
    const registry = moduleRef?.get(JobProviderRegistry);
    if (registry === undefined) throw new Error('not booted');
    vi.spyOn(registry, 'enabledProviders').mockReturnValue([failing]);
    expect((await service.scrape(profileId)).runs[0]).toMatchObject({
      errors: 1,
      gone: 0,
      matched: 0,
    });
  });

  it.each(['timeout', 'rate_limited', 'invalid detail'] as const)(
    'does not start a cooldown after a %s recheck',
    async (failure) => {
      const job = fakeJob('two');
      const gone = fakeProvider({ source: 'two', jobs: [fakeListing(job)], details: {} });
      const service = await boot([gone]);
      await service.scrape(profileId);
      const old = new Date(0);
      await prisma.jobOffer.updateMany({ data: { unpublishedCheckedAt: old } });
      const failing = fakeProvider({
        source: 'two',
        jobs: [fakeListing(job)],
        ...(failure === 'invalid detail'
          ? { details: { 'job-1': { ...job, url: 'invalid url' } } }
          : {
              detailErrors: {
                'job-1':
                  failure === 'rate_limited'
                    ? new JobProviderError(jobSource('two'), 'rate_limited', 'HTTP 429')
                    : new Error('timeout'),
              },
            }),
      });
      const registry = moduleRef?.get(JobProviderRegistry);
      if (registry === undefined) throw new Error('not booted');
      vi.spyOn(registry, 'enabledProviders').mockReturnValue([failing]);
      for (let i = 0; i < 2; i++) {
        expect((await service.scrape(profileId)).runs[0]).toMatchObject({ errors: 1, gone: 0 });
        expect((await prisma.jobOffer.findFirstOrThrow()).unpublishedCheckedAt).toEqual(old);
      }
      expect(failing.detailRequests).toEqual(['job-1', 'job-1']);
    },
  );

  it('leaves old unpublished postings unknown when detail requests have stopped', async () => {
    const first = fakeJob('two', { externalId: 'a' });
    const second = fakeJob('two', { externalId: 'b' });
    const third = fakeJob('two', { externalId: 'c' });
    const provider = fakeProvider({
      source: 'two',
      jobs: [fakeListing(first), fakeListing(second), fakeListing(second), fakeListing(third)],
      detailErrors: { a: new JobProviderError(jobSource('two'), 'rate_limited', 'HTTP 429') },
    });
    const service = await boot([provider]);
    const store = moduleRef?.get(JobOfferStore);
    if (store === undefined) throw new Error('not booted');
    await store.insertUnpublished(fakeListing(second), new Date(0));
    await store.insertUnpublished(fakeListing(third), new Date(0));
    const [run] = (await service.scrape(profileId)).runs;
    expect(run).toMatchObject({
      found: 4,
      errors: 1,
      gone: 0,
      unrecheckedUnpublished: 2,
      matched: 1,
      updated: 0,
      note: null,
    });
    expect(run?.errorMessage).toContain(
      '2 previously-unpublished postings could not be rechecked; try again later after the rate limit or block.',
    );
    expect(
      (await prisma.jobOffer.findFirstOrThrow({ where: { externalId: 'b' } })).unpublishedAt,
    ).not.toBeNull();
    expect(provider.detailRequests).toEqual(['a']);
  });

  it('deduplicates and singularizes unrechecked unpublished postings without persisting errorMessage on succeeded runs', async () => {
    const job = fakeJob('two', { externalId: 'dup-id' });
    const provider = fakeProvider({
      source: 'two',
      jobs: [fakeListing(job), fakeListing(job)],
    });
    const service = await boot([provider]);
    const store = moduleRef?.get(JobOfferStore);
    if (store === undefined) throw new Error('not booted');
    await store.insertUnpublished(fakeListing(job), new Date(0));
    const logSpy = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    const [run] = (await service.scrape(profileId, { fetchDetails: false })).runs;

    expect(run).toMatchObject({
      status: 'succeeded',
      found: 2,
      gone: 0,
      unrecheckedUnpublished: 1,
      matched: 0,
      errors: 0,
      errorMessage: null,
      note: '1 previously-unpublished posting could not be rechecked; detail fetching is disabled.',
    });
    expect(run?.note).not.toContain('--no-details');
    expect((await prisma.scrapeRun.findFirstOrThrow()).errorMessage).toBeNull();
    expect(logSpy).toHaveBeenCalledWith(
      expect.stringContaining(
        '1 previously-unpublished posting could not be rechecked; detail fetching is disabled.',
      ),
    );
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('keeps disabled-detail recheck note separate from partial-run errorMessage', async () => {
    const first = fakeJob('two', { externalId: 'a' });
    const second = fakeJob('two', { externalId: 'b' });
    const provider = fakeProvider({
      source: 'two',
      jobs: [fakeListing(first), fakeListing(second), fakeListing(second)],
      end: searchStopped('budget'),
    });
    const service = await boot([provider]);
    const store = moduleRef?.get(JobOfferStore);
    if (store === undefined) throw new Error('not booted');
    await store.insertUnpublished(fakeListing(first), new Date(0));
    await store.insertUnpublished(fakeListing(second), new Date(0));

    const [run] = (await service.scrape(profileId, { fetchDetails: false })).runs;

    expect(run).toMatchObject({
      status: 'partial',
      unrecheckedUnpublished: 2,
      errorMessage: 'Stopped early: the source request budget ran out.',
      note: '2 previously-unpublished postings could not be rechecked; detail fetching is disabled.',
    });
    expect((await prisma.scrapeRun.findFirstOrThrow()).errorMessage).toBe(
      'Stopped early: the source request budget ran out.',
    );
  });

  it('refreshes a stored listing rejected after a detail request fails', async () => {
    const job = fakeJob('two', { title: 'Accountant', tags: [], description: null });
    const provider = fakeProvider({
      source: 'two',
      jobs: [fakeListing(job)],
      detailErrors: { 'job-1': new Error('timeout') },
    });
    const service = await boot([provider]);
    const store = moduleRef?.get(JobOfferStore);
    if (store === undefined) throw new Error('not booted');
    const old = new Date('2020-01-01T00:00:00Z');
    await store.upsert(fakeListing(job), old);
    expect((await service.scrape(profileId)).runs[0]).toMatchObject({ errors: 1, updated: 1 });
    expect((await prisma.jobOffer.findFirstOrThrow()).lastSeenAt.getTime()).toBeGreaterThan(
      old.getTime(),
    );
    expect(await prisma.jobOfferMatch.count()).toBe(0);
  });

  it('does not store a match when marking a gone posting fails', async () => {
    const job = fakeJob('two');
    const provider = fakeProvider({ source: 'two', jobs: [fakeListing(job)], details: {} });
    const service = await boot([provider]);
    const store = moduleRef?.get(JobOfferStore);
    if (store === undefined) throw new Error('not booted');
    await store.upsert(fakeListing(job));
    vi.spyOn(store, 'markUnpublished').mockRejectedValue(new Error('disk full'));
    const [run] = (await service.scrape(profileId)).runs;
    expect(run).toMatchObject({ errors: 1, matched: 0 });
    expect(run?.errorMessage).toContain('Could not store or read');
    expect(await prisma.jobOfferMatch.count()).toBe(0);
  });

  it('refreshes lastSeenAt for rejected cached details', async () => {
    const job = fakeJob('two', {
      title: 'Accountant',
      tags: [],
      description: { html: '<p>Finance</p>', text: null },
    });
    const provider = fakeProvider({
      source: 'two',
      jobs: [fakeListing(job)],
      details: { 'job-1': job },
    });
    const service = await boot([provider]);
    await service.scrape(profileId);
    const old = new Date('2020-01-01T00:00:00Z');
    await prisma.jobOffer.updateMany({ data: { lastSeenAt: old } });
    await service.scrape(profileId);
    expect((await prisma.jobOffer.findFirstOrThrow()).lastSeenAt.getTime()).toBeGreaterThan(
      old.getTime(),
    );
    expect(provider.detailRequests).toEqual(['job-1']);
  });

  it('stops after an abort: the current run is cut short and later sources do not start', async () => {
    const controller = new AbortController();
    const service = await boot([new AbortingProvider(controller), fakeProvider({ source: 'one' })]);

    const result = await service.scrape(profileId, { signal: controller.signal });

    expect(result.runs).toHaveLength(1);
    expect(result.runs[0]).toMatchObject({
      source: 'aborting',
      status: 'partial',
      found: 1,
      inserted: 1,
      outcome: { complete: false, reason: 'aborted' },
    });
    expect(await prisma.scrapeRun.count()).toBe(1);
  });
});
