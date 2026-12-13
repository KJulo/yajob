import { Module } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ScrapeCommand } from '../src/cli/commands/scrape/scrape.command.js';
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
  providers: [ScrapeCommand],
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
    expect(detail).not.toHaveBeenCalled();
    expect((await db.prisma.jobOffer.findFirst())?.detailFetchedAt).toBeNull();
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
