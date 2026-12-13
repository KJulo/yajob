import { Module } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ScrapeCommand, ScrapeSignals } from '../src/cli/commands/scrape/scrape.command.js';
import { runCli } from '../src/cli/run-cli.js';
import { DiscoveryModule } from '../src/modules/discovery/index.js';
import { createTestDatabase, type TestDatabase } from './database.js';
import { fakeJob, fakeListing, FakeJobProvider, FakeJobSourceModule } from './fake-job-provider.js';

const alpha = fakeJob('fake-alpha', { published: null });
const beta = fakeJob('fake-beta', { published: null });
@Module({
  imports: [
    DiscoveryModule,
    FakeJobSourceModule.register({ source: 'fake-alpha', jobs: [alpha] }),
    FakeJobSourceModule.register({
      source: 'fake-beta',
      jobs: [fakeListing(beta)],
      details: { 'job-1': beta },
    }),
    FakeJobSourceModule.register({ source: 'fake-down', jobs: [], end: new Error('offline') }),
    FakeJobSourceModule.register({ source: 'fake-disabled', restrictionNotice: 'Restricted' }),
  ],
  providers: [ScrapeCommand, ScrapeSignals],
})
class TestCommandModule {}

async function cli(...args: string[]) {
  let stdout = '';
  let stderr = '';
  const exitCode = await runCli(args, {
    commands: [TestCommandModule],
    streams: {
      out: (text) => {
        stdout += text;
      },
      err: (text) => {
        stderr += text;
      },
    },
  });
  return { stdout, stderr, exitCode };
}

describe('yajob scrape', () => {
  let db: TestDatabase;
  beforeEach(async () => {
    db = await createTestDatabase();
    process.env.DATABASE_URL = db.url;
  });
  afterEach(async () => {
    process.env.DATABASE_URL = 'file::memory:';
    vi.restoreAllMocks();
    await db.cleanup();
  });
  async function profile(name = 'Frontend') {
    return db.prisma.searchProfile.create({
      data: {
        name,
        includeKeywords: ['Frontend'],
        excludeKeywords: [],
        workModes: [],
        location: null,
      },
    });
  }
  it('scrapes two sources with details and reports cross-source duplicates', async () => {
    await profile();
    const detail = vi.spyOn(FakeJobProvider.prototype, 'fetchDetail');
    const result = await cli('scrape', '--source', 'fake-alpha,fake-beta', '--with-details');
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain('automatically selected');
    expect(result.stdout).toMatch(/fake-beta\s+succeeded\s+1\s+1\s+1\s+0\s+1\s+0/);
    expect(result.stdout).toMatch(/TOTAL\s+2\s+2\s+2\s+0\s+1\s+0/);
    expect(detail).toHaveBeenCalledOnce();
    expect(await db.prisma.jobOffer.count()).toBe(2);
    expect(await db.prisma.jobOffer.count({ where: { duplicateOfId: { not: null } } })).toBe(1);
    expect(await db.prisma.jobOfferMatch.count()).toBe(2);
  });
  it('selects profiles and rejects missing or ambiguous profiles', async () => {
    expect((await cli('scrape')).stderr).toContain('yajob profile add');
    await profile();
    await profile('Other');
    expect((await cli('scrape')).stderr).toContain('Frontend, Other');
    expect((await cli('scrape', '--profile', 'frontend', '--source', 'fake-alpha')).exitCode).toBe(
      0,
    );
  });
  it('passes overrides to the query, and stores listings without detail', async () => {
    await profile();
    const search = vi.spyOn(FakeJobProvider.prototype, 'search');
    const detail = vi.spyOn(FakeJobProvider.prototype, 'fetchDetail');
    const result = await cli(
      'scrape',
      '--source',
      'fake-beta',
      '--keywords',
      'Frontend',
      '--remote',
      '--location',
      'Chile',
      '--since',
      '24h',
    );
    expect(result.exitCode).toBe(0);
    expect(search.mock.calls[0]?.[0]).toMatchObject({
      location: 'Chile',
      workModes: ['remote'],
      postedWithinDays: 1,
    });
    expect(search.mock.calls[0]?.[0].keywords).toContain('frontend');
    const query = search.mock.calls[0]?.[0];
    if (query === undefined) throw new Error('Provider did not receive a query');
    expect(result.stderr).toContain(
      `Filters: keywords ${query.keywords.join(', ')}; exclude none; location ${query.location ?? 'any'}; work modes ${query.workModes.join(', ')}; posted within ${String(query.postedWithinDays)} days`,
    );
    expect(detail).not.toHaveBeenCalled();
    expect((await db.prisma.jobOffer.findFirst())?.detailFetchedAt).toBeNull();
  });
  it.each([
    ['24h', 1],
    ['36h', 2],
    ['7d', 7],
  ] as const)('handles --since %s as %i days', async (since, days) => {
    await profile();
    const search = vi.spyOn(FakeJobProvider.prototype, 'search');
    const result = await cli('scrape', '--source', 'fake-alpha', '--since', since);
    expect(result.exitCode).toBe(0);
    expect(search.mock.calls[0]?.[0].postedWithinDays).toBe(days);
    if (since === '36h') expect(result.stderr).toContain('--since 36h rounded up to 2 days');
    else expect(result.stderr).not.toContain('rounded up');
  });
  it('rejects sub-day durations and empty keyword lists', async () => {
    await profile();
    const short = await cli('scrape', '--source', 'fake-alpha', '--since', '30m');
    expect(short.exitCode).toBe(1);
    expect(short.stderr).toContain('--since must be at least 24h: sources filter by whole days');
    for (const keywords of ['', ',']) {
      const result = await cli('scrape', '--source', 'fake-alpha', '--keywords', keywords);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain('--keywords needs at least one keyword');
    }
  });
  it('prints the summary and exits 130 on interruption', async () => {
    await profile();
    let interrupt: (() => void) | undefined;
    const cleanup = vi.fn();
    vi.spyOn(ScrapeSignals.prototype, 'listen').mockImplementation((handler) => {
      interrupt = handler;
      return cleanup;
    });
    vi.spyOn(FakeJobProvider.prototype, 'search').mockImplementation(async function* () {
      await Promise.resolve();
      interrupt?.();
      yield alpha;
      return { complete: true };
    });
    const result = await cli('scrape', '--source', 'fake-alpha');
    expect(result.exitCode).toBe(130);
    expect(result.stdout).toContain('TOTAL');
    expect(result.stderr).toContain('Interrupted:');
    expect(cleanup).toHaveBeenCalledOnce();
  });
  it('maps overlapping keyword overrides to a clean error', async () => {
    await db.prisma.searchProfile.create({
      data: {
        name: 'Backend',
        includeKeywords: ['Backend'],
        excludeKeywords: ['Full Stack Developer'],
        location: null,
        workModes: [],
      },
    });
    const result = await cli(
      'scrape',
      '--source',
      'fake-alpha',
      '--keywords',
      'Fullstack Developer',
    );
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('cannot be both searched for and excluded');
    expect(result.stderr).not.toContain('\n    at ');
  });
  it('rejects overrides conflicting by subphrase or synonym and punctuation-only keywords', async () => {
    await db.prisma.searchProfile.create({
      data: {
        name: 'Backend',
        includeKeywords: ['Backend'],
        excludeKeywords: ['Engineer'],
        location: null,
        workModes: [],
      },
    });
    const overlap = await cli('scrape', '--source', 'fake-alpha', '--keywords', 'React Developer');
    expect(overlap.exitCode).toBe(1);
    expect(overlap.stderr).toContain('excluded: Engineer');
    const punctuation = await cli('scrape', '--source', 'fake-alpha', '--keywords', 'React,!!!');
    expect(punctuation.exitCode).toBe(1);
    expect(punctuation.stderr).toContain('Keyword "!!!" has no letters or digits.');
  });
  it('reports invalid sources and failed runs', async () => {
    await profile();
    expect((await cli('scrape', '--source', 'nope')).stderr).toContain('yajob sources');
    const disabled = await cli('scrape', '--source', 'fake-disabled');
    expect(disabled.stderr).toContain('ENABLED_JOB_SOURCES');
    const failed = await cli('scrape', '--source', 'fake-down');
    expect(failed.exitCode).toBe(1);
    expect(failed.stdout).toContain('failed');
    expect(failed.stderr).toContain('offline');
  });
});
