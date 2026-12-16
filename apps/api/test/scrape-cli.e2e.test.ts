import { Module } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ScrapeCommand, ScrapeSignals } from '../src/cli/commands/scrape/scrape.command.js';
import { runCli } from '../src/cli/run-cli.js';
import { DatabaseBusyError, Prisma } from '../src/database/index.js';
import { canonicalJobUrlKey } from '../src/http/index.js';
import { ApplicationsModule, ApplicationsService } from '../src/modules/applications/index.js';
import { DiscoveryModule, ScrapeRunService } from '../src/modules/discovery/index.js';
import { createTestDatabase, type TestDatabase } from './database.js';
import { fakeJob, fakeListing, FakeJobProvider, FakeJobSourceModule } from './fake-job-provider.js';

const alpha = fakeJob('fake-alpha', { published: null });
const beta = fakeJob('fake-beta', { published: null });
@Module({
  imports: [
    DiscoveryModule,
    ApplicationsModule,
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
    delete process.env.ENABLED_JOB_SOURCES;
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
  it('links stored applications after a failed source and prints the link only once', async () => {
    await profile();
    const app = await db.prisma.application.create({ data: { url: alpha.url } });
    const first = await cli('scrape', '--source', 'fake-alpha,fake-down');
    expect(first.exitCode).toBe(1);
    expect(first.stdout).toContain(`Linked application ${app.id} to job offer`);
    const second = await cli('scrape', '--source', 'fake-alpha');
    expect(second.stdout).not.toContain('Linked application');
  });

  it('warns on a busy link pass without changing the scrape exit code', async () => {
    await profile();
    vi.spyOn(ApplicationsService.prototype, 'unlinkedUrlKeys').mockRejectedValue(
      new DatabaseBusyError(new Error('busy')),
    );
    const result = await cli('scrape', '--source', 'fake-down');
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('Linking applications skipped: the database is busy');
  });

  it.each(['fake-alpha', 'fake-down'])(
    'warns on unexpected linking errors while preserving %s outcome',
    async (source) => {
      await profile();
      vi.spyOn(ApplicationsService.prototype, 'unlinkedUrlKeys').mockRejectedValue(
        new Error('broken\nlookup'),
      );
      const result = await cli('scrape', '--source', source);
      expect(result.exitCode).toBe(source === 'fake-alpha' ? 0 : 1);
      expect(result.stderr).toContain('Linking applications failed: broken\\u000alookup');
    },
  );

  it('stops between links on interrupt while retaining a committed link', async () => {
    await profile();
    for (const id of ['first', 'second']) {
      const url = `https://example.test/${id}`;
      const key = canonicalJobUrlKey(url);
      await db.prisma.jobOffer.create({
        data: {
          id,
          url,
          canonicalUrl: key,
          source: 'board',
          externalId: id,
          title: id,
          company: 'Co',
        },
      });
      await db.prisma.application.create({
        data: { id, url, canonicalUrl: key, createdAt: new Date(id === 'first' ? 0 : 1) },
      });
    }
    let interrupt: ((signal: 'SIGINT' | 'SIGTERM') => void) | undefined;
    vi.spyOn(ScrapeSignals.prototype, 'listen').mockImplementation((handler) => {
      interrupt = handler;
      return () => undefined;
    });
    // Preserve the original method so the spy can commit a real link.
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const original = ApplicationsService.prototype.linkByUrl;
    const linking = vi
      .spyOn(ApplicationsService.prototype, 'linkByUrl')
      .mockImplementation(async function (this: ApplicationsService, candidates) {
        const result = await original.call(this, candidates);
        interrupt?.('SIGINT');
        return result;
      });
    const result = await cli('scrape', '--source', 'fake-down');
    expect(result.exitCode).toBe(130);
    expect(result.stderr).toContain('Interrupted:');
    expect(linking).toHaveBeenCalledOnce();
    expect(
      (await db.prisma.application.findUniqueOrThrow({ where: { id: 'first' } })).jobOfferId,
    ).toBe('first');
    expect(
      (await db.prisma.application.findUniqueOrThrow({ where: { id: 'second' } })).jobOfferId,
    ).toBeNull();
  });

  it('links an application to a stale offer stored with an escaped path', async () => {
    await profile();
    await db.prisma.jobOffer.create({
      data: {
        id: 'tilde',
        url: 'https://x.com/jobs/%7Edev',
        canonicalUrl: null,
        source: 'board',
        externalId: 'tilde',
        title: 'Dev',
        company: 'Co',
      },
    });
    const app = await db.prisma.application.create({ data: { url: 'https://x.com/jobs/~dev' } });
    const result = await cli('scrape', '--source', 'fake-alpha');
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain(`Linked application ${app.id} to job offer tilde`);
  });

  it('links an unlinked v1-keyed application to a v1-keyed offer whose v2 keys match', async () => {
    await profile();
    // Deliberately store old v1 keys: in v1, fbclid was retained and dropped the listing anchor.
    await db.prisma.jobOffer.create({
      data: {
        id: 'v1-offer',
        url: 'https://acme.example/careers?fbclid=1#backend',
        canonicalUrl: 'v1:https://acme.example/careers?fbclid=1',
        source: 'board',
        externalId: 'v1-offer',
        title: 'Backend Engineer',
        company: 'Acme',
      },
    });
    const app = await db.prisma.application.create({
      data: {
        id: 'v1-app',
        url: 'https://acme.example/careers#backend',
        canonicalUrl: 'v1:https://acme.example/careers#backend',
      },
    });
    const result = await cli('scrape', '--source', 'fake-alpha');
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain(`Linked application ${app.id} to job offer v1-offer`);
    expect(
      (await db.prisma.application.findUniqueOrThrow({ where: { id: app.id } })).jobOfferId,
    ).toBe('v1-offer');
  });

  it('links only the oldest of several unlinked applications sharing a key', async () => {
    await profile();
    const url = 'https://example.test/shared';
    const key = canonicalJobUrlKey(url);
    for (const id of ['repost-1', 'repost-2']) {
      await db.prisma.jobOffer.create({
        data: {
          id,
          url,
          canonicalUrl: key,
          source: 'board',
          externalId: id,
          title: id,
          company: 'Co',
        },
      });
    }
    await db.prisma.application.createMany({
      data: [
        { id: 'newer', url, canonicalUrl: key, createdAt: new Date(1) },
        { id: 'older', url, canonicalUrl: key, createdAt: new Date(0) },
      ],
    });
    const result = await cli('scrape', '--source', 'fake-alpha');
    expect(result.exitCode).toBe(0);
    const rows = await db.prisma.application.findMany({ orderBy: { id: 'asc' } });
    expect(rows.map((row) => [row.id, row.jobOfferId])).toEqual([
      ['newer', null],
      ['older', 'repost-1'],
    ]);
  });

  it('warns about a failing candidate and keeps linking the others', async () => {
    await profile();
    for (const [index, id] of ['first', 'broken', 'third'].entries()) {
      const url = `https://example.test/${id}`;
      const key = canonicalJobUrlKey(url);
      await db.prisma.jobOffer.create({
        data: {
          id,
          url,
          canonicalUrl: key,
          source: 'board',
          externalId: id,
          title: id,
          company: 'Co',
        },
      });
      await db.prisma.application.create({
        data: { id, url, canonicalUrl: key, createdAt: new Date(index) },
      });
    }
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const original = ApplicationsService.prototype.linkByUrl;
    vi.spyOn(ApplicationsService.prototype, 'linkByUrl').mockImplementation(async function (
      this: ApplicationsService,
      candidates,
    ) {
      if (candidates[0]?.applicationId === 'broken')
        return [{ applicationId: 'broken', outcome: 'error', error: new Error('bad\nrow') }];
      return original.call(this, candidates);
    });
    const result = await cli('scrape', '--source', 'fake-down');
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('Linking application broken failed: bad\\u000arow');
    expect(result.stdout).toContain('Linked application first to job offer first');
    expect(result.stdout).toContain('Linked application third to job offer third');
  });

  it('stops the link pass on a busy candidate', async () => {
    await profile();
    for (const [index, id] of ['first', 'second'].entries()) {
      const url = `https://example.test/${id}`;
      const key = canonicalJobUrlKey(url);
      await db.prisma.jobOffer.create({
        data: {
          id,
          url,
          canonicalUrl: key,
          source: 'board',
          externalId: id,
          title: id,
          company: 'Co',
        },
      });
      await db.prisma.application.create({
        data: { id, url, canonicalUrl: key, createdAt: new Date(index) },
      });
    }
    const linking = vi
      .spyOn(ApplicationsService.prototype, 'linkByUrl')
      .mockResolvedValue([
        { applicationId: 'first', outcome: 'error', error: new DatabaseBusyError(new Error('x')) },
      ]);
    const result = await cli('scrape', '--source', 'fake-down');
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('Linking applications skipped: the database is busy');
    expect(linking).toHaveBeenCalledOnce();
  });

  async function seedCandidates(ids: readonly string[]) {
    for (const [index, id] of ids.entries()) {
      const url = `https://example.test/${id}`;
      const key = canonicalJobUrlKey(url);
      await db.prisma.jobOffer.create({
        data: {
          id,
          url,
          canonicalUrl: key,
          source: 'board',
          externalId: id,
          title: id,
          company: 'Co',
        },
      });
      await db.prisma.application.create({
        data: { id, url, canonicalUrl: key, createdAt: new Date(index) },
      });
    }
  }

  function prismaFatalError(kind: 'readonly' | 'full'): Prisma.PrismaClientKnownRequestError {
    if (kind === 'readonly')
      return new Prisma.PrismaClientKnownRequestError(
        'Database error. Code: `SQLITE_READONLY`. Message: `attempt to write a readonly database`',
        {
          code: 'P2039',
          clientVersion: '7.10.1',
          meta: {
            driverAdapterError: {
              name: 'DriverAdapterError',
              cause: {
                originalCode: 'SQLITE_READONLY',
                originalMessage: 'attempt to write a readonly database',
                kind: 'sqlite',
                extendedCode: 1,
                message: 'attempt to write a readonly database',
              },
            },
          },
        },
      );
    return new Prisma.PrismaClientKnownRequestError(
      'Database error. Code: `SQLITE_FULL`. Message: `database or disk is full`',
      {
        code: 'P2010',
        clientVersion: '7.10.1',
        meta: {
          driverAdapterError: {
            name: 'DriverAdapterError',
            cause: {
              originalCode: 'SQLITE_FULL',
              originalMessage: 'database or disk is full',
              kind: 'sqlite',
              extendedCode: 1,
              message: 'database or disk is full',
            },
          },
        },
      },
    );
  }

  it.each([[['first', 'second']], [['only']]])(
    'exits 130 and warns busy when an interrupt arrives during a busy link among %j',
    async (ids) => {
      await profile();
      await seedCandidates(ids);
      let interrupt: ((signal: 'SIGINT' | 'SIGTERM') => void) | undefined;
      vi.spyOn(ScrapeSignals.prototype, 'listen').mockImplementation((handler) => {
        interrupt = handler;
        return () => undefined;
      });
      const linking = vi
        .spyOn(ApplicationsService.prototype, 'linkByUrl')
        .mockImplementation((candidates) => {
          interrupt?.('SIGINT');
          return Promise.resolve([
            {
              applicationId: candidates[0]?.applicationId ?? '',
              outcome: 'error',
              error: new DatabaseBusyError(new Error('busy')),
            },
          ]);
        });
      const result = await cli('scrape', '--source', 'fake-alpha');
      expect(result.exitCode).toBe(130);
      expect(linking).toHaveBeenCalledOnce();
      expect(result.stderr).toContain('Linking applications skipped: the database is busy');
      expect(result.stderr).toContain('Interrupted:');
    },
  );

  it('keeps linking newer applications after older ones fail', async () => {
    await profile();
    await seedCandidates(['old1', 'old2', 'old3', 'good']);
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const original = ApplicationsService.prototype.linkByUrl;
    vi.spyOn(ApplicationsService.prototype, 'linkByUrl').mockImplementation(async function (
      this: ApplicationsService,
      candidates,
    ) {
      const id = candidates[0]?.applicationId ?? '';
      if (id === 'good') return original.call(this, candidates);
      return [{ applicationId: id, outcome: 'error', error: new Error(`broken ${id}`) }];
    });
    const result = await cli('scrape', '--source', 'fake-alpha');
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('Linked application good to job offer good');
    for (const id of ['old1', 'old2', 'old3'])
      expect(result.stderr).toContain(`Linking application ${id} failed: broken ${id}`);
    expect(result.stderr).not.toContain('more failure');
  });

  it('prints a repeated failure once and names up to five repeated applications in the summary', async () => {
    await profile();
    const ids = ['f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7', 'f8'];
    await seedCandidates(ids);
    const linking = vi
      .spyOn(ApplicationsService.prototype, 'linkByUrl')
      .mockImplementation((candidates) =>
        Promise.resolve([
          {
            applicationId: candidates[0]?.applicationId ?? '',
            outcome: 'error',
            error: new Error('read-only\ndb'),
          },
        ]),
      );
    const result = await cli('scrape', '--source', 'fake-alpha');
    expect(result.exitCode).toBe(0);
    expect(linking).toHaveBeenCalledTimes(ids.length);
    expect(result.stderr.match(/failed: read-only/g)).toHaveLength(1);
    expect(result.stderr).toContain('Linking application f1 failed: read-only\\u000adb');
    expect(result.stderr).toContain(
      'Linking applications: 7 more failures with the same error (applications f2, f3, f4, f5, f6 and 2 more): read-only\\u000adb',
    );
  });

  it('uses singular wording and escapes ids when exactly one repeat occurs', async () => {
    await profile();
    await seedCandidates(['first', 'bad\nid']);
    vi.spyOn(ApplicationsService.prototype, 'linkByUrl').mockImplementation((candidates) =>
      Promise.resolve([
        {
          applicationId: candidates[0]?.applicationId ?? '',
          outcome: 'error',
          error: new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
            code: 'P2002',
            clientVersion: '7.10.1',
          }),
        },
      ]),
    );
    const result = await cli('scrape', '--source', 'fake-alpha');
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain('Linking application first failed: Unique constraint failed');
    expect(result.stderr).toContain(
      'Linking applications: 1 more failure with the same error (application bad\\u000aid): Unique constraint failed',
    );
  });

  it('stops the link pass on a fatal readonly database error and names untouched candidates', async () => {
    await profile();
    await seedCandidates(['c1', 'c2', 'c3', 'c4', 'c5']);
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const original = ApplicationsService.prototype.linkByUrl;
    const linking = vi
      .spyOn(ApplicationsService.prototype, 'linkByUrl')
      .mockImplementation(async function (this: ApplicationsService, candidates) {
        if (candidates[0]?.applicationId === 'c2')
          return [{ applicationId: 'c2', outcome: 'error', error: prismaFatalError('readonly') }];
        return original.call(this, candidates);
      });
    const result = await cli('scrape', '--source', 'fake-alpha');
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('Linked application c1 to job offer c1');
    expect(result.stderr).toContain('Linking application c2 failed:');
    expect(result.stderr).toContain('SQLITE_READONLY');
    expect(result.stderr).toContain(
      'Linking applications stopped: 3 candidates not tried; the next scrape will retry.',
    );
    expect(linking.mock.calls.map(([batch]) => batch[0]?.applicationId)).toEqual(['c1', 'c2']);
  });

  it('omits the stopped line when a fatal disk-full error happens on the last candidate', async () => {
    await profile();
    await seedCandidates(['c1', 'c2']);
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const original = ApplicationsService.prototype.linkByUrl;
    const linking = vi
      .spyOn(ApplicationsService.prototype, 'linkByUrl')
      .mockImplementation(async function (this: ApplicationsService, candidates) {
        if (candidates[0]?.applicationId === 'c2')
          return [{ applicationId: 'c2', outcome: 'error', error: prismaFatalError('full') }];
        return original.call(this, candidates);
      });
    const result = await cli('scrape', '--source', 'fake-alpha');
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('Linked application c1 to job offer c1');
    expect(result.stderr).toContain('Linking application c2 failed:');
    expect(result.stderr).toContain('SQLITE_FULL');
    expect(result.stderr).not.toContain('Linking applications stopped:');
    expect(linking.mock.calls.map(([batch]) => batch[0]?.applicationId)).toEqual(['c1', 'c2']);
  });

  it('still prints earlier repeat summaries after a fatal database error stops the pass', async () => {
    await profile();
    await seedCandidates(['e1', 'e2', 'f3', 'u4']);
    const linking = vi
      .spyOn(ApplicationsService.prototype, 'linkByUrl')
      .mockImplementation((candidates) => {
        const id = candidates[0]?.applicationId ?? '';
        if (id === 'f3')
          return Promise.resolve([
            { applicationId: id, outcome: 'error', error: prismaFatalError('readonly') },
          ]);
        return Promise.resolve([
          { applicationId: id, outcome: 'error', error: new Error('transient problem') },
        ]);
      });
    const result = await cli('scrape', '--source', 'fake-alpha');
    expect(result.exitCode).toBe(0);
    expect(linking.mock.calls.map(([batch]) => batch[0]?.applicationId)).toEqual([
      'e1',
      'e2',
      'f3',
    ]);
    const fatalIdx = result.stderr.indexOf('Linking application f3 failed:');
    const stoppedIdx = result.stderr.indexOf(
      'Linking applications stopped: 1 candidate not tried; the next scrape will retry.',
    );
    const summaryIdx = result.stderr.indexOf(
      'Linking applications: 1 more failure with the same error (application e2): transient problem',
    );
    expect(fatalIdx).toBeGreaterThan(-1);
    expect(stoppedIdx).toBeGreaterThan(fatalIdx);
    expect(summaryIdx).toBeGreaterThan(stoppedIdx);
  });

  it('prints a fatal error line even when its message matches an earlier non-fatal error without counting it as a repeat', async () => {
    await profile();
    const fatal = prismaFatalError('readonly');
    await seedCandidates(['e1', 'f2', 'u3']);
    const linking = vi
      .spyOn(ApplicationsService.prototype, 'linkByUrl')
      .mockImplementation((candidates) => {
        const id = candidates[0]?.applicationId ?? '';
        if (id === 'f2')
          return Promise.resolve([{ applicationId: id, outcome: 'error', error: fatal }]);
        return Promise.resolve([
          { applicationId: id, outcome: 'error', error: new Error(fatal.message) },
        ]);
      });
    const result = await cli('scrape', '--source', 'fake-alpha');
    expect(result.exitCode).toBe(0);
    expect(linking.mock.calls.map(([batch]) => batch[0]?.applicationId)).toEqual(['e1', 'f2']);
    expect(result.stderr).toContain(`Linking application e1 failed: ${fatal.message}`);
    expect(result.stderr).toContain(`Linking application f2 failed: ${fatal.message}`);
    expect(result.stderr).toContain(
      'Linking applications stopped: 1 candidate not tried; the next scrape will retry.',
    );
    expect(result.stderr).not.toContain('more failure');
  });

  it('scrapes two sources with details and reports cross-source duplicates', async () => {
    await profile();
    const detail = vi.spyOn(FakeJobProvider.prototype, 'fetchDetail');
    const result = await cli('scrape', '--source', 'fake-alpha,fake-beta');
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain('automatically selected');
    expect(result.stderr).not.toContain('--with-details is deprecated');
    expect(result.stdout).toMatch(/fake-beta\s+succeeded\s+1\s+1\s+1\s+0\s+1\s+0/);
    expect(result.stdout).toMatch(/TOTAL\s+2\s+2\s+2\s+0\s+1\s+0/);
    expect(detail).toHaveBeenCalledOnce();
    expect(await db.prisma.jobOffer.count()).toBe(2);
    expect(await db.prisma.jobOffer.count({ where: { duplicateOfId: { not: null } } })).toBe(1);
    expect(await db.prisma.jobOfferMatch.count()).toBe(2);
  });
  it.each([[[]], [['--with-details']]])('fetches detail with flags %j', async (flags) => {
    await profile();
    const detail = vi.spyOn(FakeJobProvider.prototype, 'fetchDetail');
    const result = await cli('scrape', '--source', 'fake-beta', ...flags);
    expect(result.exitCode).toBe(0);
    expect(detail).toHaveBeenCalledOnce();
    expect((await db.prisma.jobOffer.findFirstOrThrow()).detailFetchedAt).not.toBeNull();
    if (flags.includes('--with-details'))
      expect(result.stderr).toContain('--with-details is deprecated');
    else expect(result.stderr).not.toContain('--with-details is deprecated');
  });
  it('does not print the --with-details deprecation warning when validation fails', async () => {
    const noProfile = await cli('scrape', '--with-details');
    expect(noProfile.exitCode).toBe(1);
    expect(noProfile.stderr).not.toContain('--with-details is deprecated');

    await profile();
    const badSince = await cli('scrape', '--with-details', '--since', '1h');
    expect(badSince.exitCode).toBe(1);
    expect(badSince.stderr).not.toContain('--with-details is deprecated');

    const badSource = await cli('scrape', '--with-details', '--source', 'nope');
    expect(badSource.exitCode).toBe(1);
    expect(badSource.stderr).not.toContain('--with-details is deprecated');
  });
  it.each([
    ['--with-details', '--no-details'],
    ['--no-details', '--with-details'],
  ])('rejects conflicting detail flags %s %s', async (...flags) => {
    await profile();
    const result = await cli('scrape', ...flags);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('--with-details and --no-details cannot be used together');
    expect(await db.prisma.scrapeRun.count()).toBe(0);
  });
  it('prints the recheck note on a successful listing-only run', async () => {
    await profile();
    vi.spyOn(FakeJobProvider.prototype, 'fetchDetail').mockResolvedValue({ status: 'gone' });
    expect((await cli('scrape', '--source', 'fake-beta')).exitCode).toBe(0);
    const firstRun = await db.prisma.scrapeRun.findFirstOrThrow();
    await db.prisma.jobOffer.updateMany({ data: { unpublishedCheckedAt: new Date(0) } });
    const result = await cli('scrape', '--source', 'fake-beta', '--no-details');
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain(
      'fake-beta: 1 previously-unpublished posting could not be rechecked; detail fetching is disabled. Run without --no-details to recheck.',
    );
    expect((await db.prisma.jobOffer.findFirstOrThrow()).unpublishedAt).not.toBeNull();
    expect(await db.prisma.jobOfferMatch.count()).toBe(0);
    expect(await db.prisma.scrapeRun.count()).toBe(2);
    const secondRun = await db.prisma.scrapeRun.findFirstOrThrow({
      where: { id: { not: firstRun.id } },
    });
    expect(secondRun).toMatchObject({ status: 'succeeded', errorMessage: null, gone: 0 });
  });
  it('applies stored detail when --no-details skips requests', async () => {
    const savedProfile = await profile();
    await db.prisma.searchProfile.update({
      where: { id: savedProfile.id },
      data: { includeKeywords: ['React'] },
    });
    vi.spyOn(FakeJobProvider.prototype, 'search').mockImplementation(async function* () {
      await Promise.resolve();
      yield { ...fakeListing(beta), tags: [] };
      return { complete: true };
    });
    expect((await cli('scrape', '--source', 'fake-beta')).exitCode).toBe(0);
    expect((await db.prisma.jobOffer.findFirstOrThrow()).detailFetchedAt).not.toBeNull();
    expect(await db.prisma.jobOfferMatch.count()).toBe(1);
    await db.prisma.jobOfferMatch.deleteMany();
    const detail = vi.spyOn(FakeJobProvider.prototype, 'fetchDetail');
    const result = await cli('scrape', '--source', 'fake-beta', '--no-details');
    expect(result.exitCode).toBe(0);
    expect(detail).not.toHaveBeenCalled();
    expect((await db.prisma.jobOfferMatch.findFirstOrThrow()).matchedKeywords).toEqual(['React']);
  });
  it('selects profiles and rejects missing or ambiguous profiles', async () => {
    expect((await cli('scrape')).stderr).toContain('yajob profile add');
    const first = await profile();
    await profile('Other');
    expect((await cli('scrape')).stderr).toContain('Frontend, Other');
    expect((await cli('scrape', '--profile', 'frontend', '--source', 'fake-alpha')).exitCode).toBe(
      0,
    );
    await profile(first.id);
    const ambiguous = await cli('scrape', '--profile', first.id, '--source', 'fake-alpha');
    expect(ambiguous.exitCode).toBe(1);
    expect(ambiguous.stderr).toBe(
      `yajob: "${first.id}" matches more than one search profile (an id and a name, or names that differ only in case); use the exact name or id.\n`,
    );
  });
  it('formats invalid profile errors with the name on one line', async () => {
    const row = await db.prisma.searchProfile.create({
      data: { name: 'Broken $&', includeKeywords: 'bad', excludeKeywords: [], workModes: [] },
    });
    for (const args of [[], ['--profile', 'broken $&'], ['--profile', row.id]]) {
      const result = await cli('scrape', ...args);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toMatch(
        /^yajob: Search profile "Broken \$&" cannot be searched with: [^\n]+includeKeywords\n$/,
      );
      expect(result.stderr).not.toContain(row.id);
    }
  });
  it.each([
    ['--keywords', 'Go\nDev'],
    ['--keywords', 'Go\u202eDev'],
    ['--keywords', 'Go\u200bDev'],
    ['--keywords', 'Go\u2066Dev'],
    ['--keywords', 'Go\u2028Dev'],
    ['--keywords', '\ufeffGo'],
    ['--keywords', 'Go\u2028'],
    ['--location', 'San\ttiago'],
    ['--location', 'Chile\u202e'],
    ['--location', 'Chile\u200b'],
    ['--location', 'Chile\u2069'],
    ['--location', 'San\u2028tiago'],
    ['--location', '\ufeffChile'],
    ['--location', 'Chile\u2029'],
  ])(
    'rejects controls and invisible chars in %s overrides before calling providers',
    async (flag, value) => {
      await profile();
      const search = vi.spyOn(FakeJobProvider.prototype, 'search');
      const result = await cli('scrape', '--source', 'fake-alpha', flag, value);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain('cannot contain invisible or control characters');
      expect(search).not.toHaveBeenCalled();
    },
  );

  it('allows overriding a stored profile field that contains control characters', async () => {
    await db.prisma.searchProfile.create({
      data: {
        name: 'BrokenLoc',
        includeKeywords: ['Frontend'],
        excludeKeywords: [],
        location: 'San\ttiago',
        workModes: [],
      },
    });
    const result = await cli('scrape', '--source', 'fake-alpha', '--location', 'Chile');
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain('location Chile');
    expect(result.stderr).toContain('Matches are not saved to profile BrokenLoc');
  });

  it('scrapes stored profiles with U+200B or control chars in the name and prints them escaped', async () => {
    const first = await db.prisma.searchProfile.create({
      data: {
        name: 'Legacy\u001b\u200bName',
        includeKeywords: ['Frontend\u200b'],
        excludeKeywords: ['Intern\u200b'],
        location: null,
        workModes: [],
      },
    });
    await profile('Other');
    const choose = await cli('scrape', '--source', 'fake-alpha');
    expect(choose.exitCode).toBe(1);
    expect(choose.stderr).toContain(
      'Choose a profile with --profile: Legacy\\u001b\\u200bName, Other.',
    );
    expect(choose.stderr).not.toContain('\u001b');
    expect(choose.stderr).not.toContain('\u200b');

    const scraped = await cli('scrape', '--profile', first.id, '--source', 'fake-alpha');
    expect(scraped.exitCode).toBe(0);
    expect(scraped.stderr).toContain('Profile: Legacy\\u001b\\u200bName');
    expect(scraped.stderr).toContain('exclude Intern\\u200b');
    expect(scraped.stdout + scraped.stderr).not.toContain('\u001b');
    expect(scraped.stdout + scraped.stderr).not.toContain('\u200b');
    expect(await db.prisma.jobOfferMatch.count({ where: { searchProfileId: first.id } })).toBe(1);
  });
  it('trims whitespace around each comma-separated keyword', async () => {
    await profile();
    const search = vi.spyOn(FakeJobProvider.prototype, 'search');
    const result = await cli('scrape', '--source', 'fake-alpha', '--keywords', 'Go\t,Rust\r');
    expect(result.exitCode).toBe(0);
    expect(search.mock.calls[0]?.[0].keywords).toEqual(expect.arrayContaining(['go', 'rust']));
  });
  it('passes overrides to the query and stores listings without detail with --no-details', async () => {
    await profile();
    const search = vi.spyOn(FakeJobProvider.prototype, 'search');
    const resolve = vi.spyOn(ScrapeRunService.prototype, 'resolveQuery');
    const detail = vi.spyOn(FakeJobProvider.prototype, 'fetchDetail');
    const result = await cli(
      'scrape',
      '--source',
      'fake-beta',
      '--keywords',
      'Developer',
      '--remote',
      '--location',
      'Chile',
      '--since',
      '24h',
      '--no-details',
    );
    expect(result.exitCode).toBe(0);
    expect(search.mock.calls[0]?.[0]).toMatchObject({
      location: 'Chile',
      workModes: ['remote'],
      postedWithinDays: 1,
    });
    expect(search.mock.calls[0]?.[0].keywords).toContain('developer');
    const query = search.mock.calls[0]?.[0];
    if (query === undefined) throw new Error('Provider did not receive a query');
    expect(result.stderr).toContain(
      `Filters: keywords ${query.keywords.join(', ')}; exclude none; location ${query.location ?? 'any'}; work modes ${query.workModes.join(', ')}; posted within ${String(query.postedWithinDays)} days`,
    );
    expect(detail).not.toHaveBeenCalled();
    expect(resolve).toHaveBeenCalledOnce();
    expect(result.stderr).toContain('Matches are not saved to profile Frontend');
    expect(await db.prisma.jobOfferMatch.count()).toBe(0);
    expect((await db.prisma.jobOffer.findFirst())?.detailFetchedAt).toBeNull();
    const same = await cli('scrape', '--source', 'fake-alpha', '--keywords', 'frontend');
    expect(same.exitCode).toBe(0);
    expect(same.stderr).not.toContain('Matches are not saved');
    expect((await db.prisma.jobOfferMatch.findFirstOrThrow()).matchedKeywords).toEqual([
      'Frontend',
    ]);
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
    expect(result.stderr).not.toContain('Matches are not saved');
    expect(await db.prisma.jobOfferMatch.count()).toBe(1);
  });
  it('rejects sub-day durations and empty keyword lists', async () => {
    await profile();
    await profile('Other');
    const short = await cli('scrape', '--since', '1h');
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
    let interrupt: ((signal: 'SIGINT' | 'SIGTERM') => void) | undefined;
    const cleanup = vi.fn();
    const linking = vi.spyOn(ApplicationsService.prototype, 'unlinkedUrlKeys');
    const exit = vi.spyOn(ScrapeSignals.prototype, 'exit').mockImplementation(() => undefined);
    vi.spyOn(ScrapeSignals.prototype, 'listen').mockImplementation((handler) => {
      interrupt = handler;
      return cleanup;
    });
    vi.spyOn(FakeJobProvider.prototype, 'search').mockImplementation(
      async function* (_query, context) {
        await Promise.resolve();
        yield alpha;
        interrupt?.('SIGINT');
        context.signal.throwIfAborted();
        return { complete: true };
      },
    );
    const result = await cli('scrape', '--source', 'fake-alpha');
    expect(result.exitCode).toBe(130);
    expect(result.stdout).toContain('TOTAL');
    expect(result.stderr).toContain('Interrupted:');
    expect(exit).not.toHaveBeenCalled();
    expect(cleanup).toHaveBeenCalledOnce();
    expect(linking).not.toHaveBeenCalled();
  });
  it('handles SIGTERM with a summary and exit code 143', async () => {
    await profile();
    let interrupt: ((signal: 'SIGINT' | 'SIGTERM') => void) | undefined;
    const cleanup = vi.fn();
    vi.spyOn(ScrapeSignals.prototype, 'listen').mockImplementation((handler) => {
      interrupt = handler;
      return cleanup;
    });
    vi.spyOn(FakeJobProvider.prototype, 'search').mockImplementation(
      async function* (_query, context) {
        await Promise.resolve();
        interrupt?.('SIGTERM');
        context.signal.throwIfAborted();
        yield alpha;
        return { complete: true };
      },
    );
    const result = await cli('scrape', '--source', 'fake-alpha');
    expect(result.exitCode).toBe(143);
    expect(result.stdout).toContain('TOTAL');
    expect(result.stderr).toContain('Interrupted:');
    expect(cleanup).toHaveBeenCalledOnce();
  });
  it.each([
    [130, 'SIGINT'],
    [143, 'SIGTERM'],
  ] as const)(
    'exits %i with Interrupted when %s arrives after the last source finishes',
    async (code, signal) => {
      await profile();
      let interrupt: ((sig: 'SIGINT' | 'SIGTERM') => void) | undefined;
      const cleanup = vi.fn();
      const linking = vi.spyOn(ApplicationsService.prototype, 'unlinkedUrlKeys');
      vi.spyOn(ScrapeSignals.prototype, 'listen').mockImplementation((handler) => {
        interrupt = handler;
        return cleanup;
      });
      vi.spyOn(FakeJobProvider.prototype, 'search').mockImplementation(async function* () {
        await Promise.resolve();
        yield alpha;
        interrupt?.(signal);
        return { complete: true };
      });
      const result = await cli('scrape', '--source', 'fake-alpha');
      expect(result.exitCode).toBe(code);
      expect(result.stdout).toContain('TOTAL');
      expect(result.stderr).toContain('Interrupted:');
      expect(cleanup).toHaveBeenCalledOnce();
      expect(linking).not.toHaveBeenCalled();
    },
  );
  it('exits 130 instead of 1 when a source fails and an interrupt arrives', async () => {
    await profile();
    let interrupt: ((signal: 'SIGINT' | 'SIGTERM') => void) | undefined;
    const cleanup = vi.fn();
    vi.spyOn(ScrapeSignals.prototype, 'listen').mockImplementation((handler) => {
      interrupt = handler;
      return cleanup;
    });
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const original = FakeJobProvider.prototype.search;
    vi.spyOn(FakeJobProvider.prototype, 'search').mockImplementation(async function* (
      this: FakeJobProvider,
      query,
      context,
    ) {
      interrupt?.('SIGINT');
      return yield* original.call(this, query, context);
    });
    const result = await cli('scrape', '--source', 'fake-down');
    expect(result.exitCode).toBe(130);
    expect(result.stdout).toContain('failed');
    expect(result.stderr).toContain('fake-down: Search stopped (error): offline');
    expect(result.stderr).toContain('Interrupted:');
    expect(cleanup).toHaveBeenCalledOnce();
  });
  it('warns and exits 130 when scraper.scrape throws after an interrupt', async () => {
    await profile();
    let interrupt: ((signal: 'SIGINT' | 'SIGTERM') => void) | undefined;
    const cleanup = vi.fn();
    const linking = vi.spyOn(ApplicationsService.prototype, 'unlinkedUrlKeys');
    vi.spyOn(ScrapeSignals.prototype, 'listen').mockImplementation((handler) => {
      interrupt = handler;
      return cleanup;
    });
    vi.spyOn(ScrapeRunService.prototype, 'scrape').mockImplementation(() => {
      interrupt?.('SIGINT');
      return Promise.reject(new Error('scrape\nexploded'));
    });
    const result = await cli('scrape', '--source', 'fake-alpha');
    expect(result.exitCode).toBe(130);
    expect(result.stderr).toContain('scrape\\u000aexploded');
    expect(result.stderr).toContain('Interrupted:');
    expect(cleanup).toHaveBeenCalledOnce();
    expect(linking).not.toHaveBeenCalled();
  });
  it('exits 130 when an interrupt after the last source leaves link candidates pending', async () => {
    await profile();
    await db.prisma.jobOffer.create({
      data: {
        id: 'pending',
        url: 'https://example.test/pending',
        canonicalUrl: canonicalJobUrlKey('https://example.test/pending'),
        source: 'board',
        externalId: 'pending',
        title: 'Pending',
        company: 'Co',
      },
    });
    const app = await db.prisma.application.create({
      data: { url: 'https://example.test/pending' },
    });
    let interrupt: ((signal: 'SIGINT' | 'SIGTERM') => void) | undefined;
    vi.spyOn(ScrapeSignals.prototype, 'listen').mockImplementation((handler) => {
      interrupt = handler;
      return () => undefined;
    });
    vi.spyOn(FakeJobProvider.prototype, 'search').mockImplementation(async function* () {
      await Promise.resolve();
      yield alpha;
      interrupt?.('SIGINT');
      return { complete: true };
    });
    const linking = vi.spyOn(ApplicationsService.prototype, 'linkByUrl');
    const result = await cli('scrape', '--source', 'fake-alpha');
    expect(result.exitCode).toBe(130);
    expect(result.stderr).toContain('Interrupted:');
    expect(linking).not.toHaveBeenCalled();
    expect(
      (await db.prisma.application.findUniqueOrThrow({ where: { id: app.id } })).jobOfferId,
    ).toBeNull();
  });
  it('exits 130 when an interrupt arrives with unlinked applications and no candidate is linked', async () => {
    await profile();
    const app = await db.prisma.application.create({
      data: { url: 'https://example.test/unmatched' },
    });
    let interrupt: ((signal: 'SIGINT' | 'SIGTERM') => void) | undefined;
    vi.spyOn(ScrapeSignals.prototype, 'listen').mockImplementation((handler) => {
      interrupt = handler;
      return () => undefined;
    });
    vi.spyOn(FakeJobProvider.prototype, 'search').mockImplementation(async function* () {
      await Promise.resolve();
      yield alpha;
      interrupt?.('SIGINT');
      return { complete: true };
    });
    const linking = vi.spyOn(ApplicationsService.prototype, 'linkByUrl');
    const result = await cli('scrape', '--source', 'fake-alpha');
    expect(result.exitCode).toBe(130);
    expect(result.stderr).toContain('Interrupted:');
    expect(linking).not.toHaveBeenCalled();
    expect(
      (await db.prisma.application.findUniqueOrThrow({ where: { id: app.id } })).jobOfferId,
    ).toBeNull();
  });
  it('removes the handler and attempts cleanup on a second interrupt', async () => {
    await profile();
    let interrupt: ((signal: 'SIGINT' | 'SIGTERM') => void) | undefined;
    const cleanup = vi.fn();
    const exit = vi.spyOn(ScrapeSignals.prototype, 'exit').mockImplementation(() => undefined);
    let resolveExit: (() => void) | undefined;
    const exited = new Promise<void>((resolve) => {
      resolveExit = resolve;
    });
    let resolveCleanup: (() => void) | undefined;
    const cleaned = new Promise<void>((resolve) => {
      resolveCleanup = resolve;
    });
    // Preserve the instance when invoking the original method below.
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const failInterrupted = ScrapeRunService.prototype.failInterrupted;
    vi.spyOn(ScrapeRunService.prototype, 'failInterrupted').mockImplementation(async function (
      this: ScrapeRunService,
    ) {
      await failInterrupted.call(this);
      resolveCleanup?.();
    });
    exit.mockImplementation(() => {
      resolveExit?.();
    });
    vi.spyOn(ScrapeSignals.prototype, 'listen').mockImplementation((handler) => {
      interrupt = handler;
      return cleanup;
    });
    vi.spyOn(FakeJobProvider.prototype, 'search').mockImplementation(
      async function* (_query, context) {
        await Promise.resolve();
        interrupt?.('SIGINT');
        interrupt?.('SIGINT');
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            Promise.all([cleaned, exited]),
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => {
                reject(new Error('Timed out waiting for cleanup and exit'));
              }, 2000);
            }),
          ]);
        } finally {
          clearTimeout(timer);
        }
        context.signal.throwIfAborted();
        yield alpha;
        return { complete: true };
      },
    );
    const result = await cli('scrape', '--source', 'fake-alpha');
    expect(exit).toHaveBeenCalledExactlyOnceWith(130);
    expect(cleanup).toHaveBeenCalledOnce();
    expect(cleanup.mock.invocationCallOrder[0]).toBeLessThan(exit.mock.invocationCallOrder[0] ?? 0);
    expect(result.exitCode).toBe(130);
    const run = await db.prisma.scrapeRun.findFirstOrThrow();
    expect(run).toMatchObject({
      status: 'failed',
      errorMessage: 'Interrupted (forced exit)',
    });
    expect(run.finishedAt).toBeInstanceOf(Date);
  });
  it('forces exit when cleanup never resolves', async () => {
    await profile();
    let interrupt: ((signal: 'SIGINT' | 'SIGTERM') => void) | undefined;
    vi.spyOn(ScrapeSignals.prototype, 'listen').mockImplementation((handler) => {
      interrupt = handler;
      return () => undefined;
    });
    const exit = vi.spyOn(ScrapeSignals.prototype, 'exit').mockImplementation(() => undefined);
    let exitCallsBeforeDeadline: number | undefined;
    vi.spyOn(ScrapeRunService.prototype, 'failInterrupted').mockImplementation(
      () => new Promise<void>(() => undefined),
    );
    vi.spyOn(FakeJobProvider.prototype, 'search').mockImplementation(async function* () {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        interrupt?.('SIGINT');
        interrupt?.('SIGINT');
        await vi.advanceTimersByTimeAsync(2_999);
        exitCallsBeforeDeadline = exit.mock.calls.length;
        await vi.advanceTimersByTimeAsync(1);
      } finally {
        vi.useRealTimers();
      }
      yield alpha;
      return { complete: true };
    });
    await cli('scrape', '--source', 'fake-alpha');
    expect(exitCallsBeforeDeadline).toBe(0);
    expect(exit).toHaveBeenCalledExactlyOnceWith(130);
  });
  it('prints the restriction notice before running an opt-in restricted source', async () => {
    await profile();
    process.env.ENABLED_JOB_SOURCES = 'fake-alpha,fake-disabled';
    const events: string[] = [];
    const search = vi
      .spyOn(FakeJobProvider.prototype, 'search')
      .mockImplementation(async function* (_query, context) {
        events.push('search');
        await Promise.resolve();
        context.signal.throwIfAborted();
        yield fakeJob('fake-disabled', { published: null });
        return { complete: true };
      });
    let stdout = '';
    let stderr = '';
    const exitCode = await runCli(['scrape', '--source', 'fake-disabled'], {
      commands: [TestCommandModule],
      streams: {
        out: (text) => {
          events.push('stdout');
          stdout += text;
        },
        err: (text) => {
          if (text.includes('opt-in restricted source')) events.push('notice');
          stderr += text;
        },
      },
    });
    expect(exitCode).toBe(0);
    expect(search).toHaveBeenCalledOnce();
    expect(stderr).toContain('fake-disabled is an opt-in restricted source: Restricted');
    expect(stdout).toContain('TOTAL');
    expect(events.indexOf('notice')).toBeGreaterThanOrEqual(0);
    expect(events.indexOf('notice')).toBeLessThan(events.indexOf('search'));
    expect(events.indexOf('notice')).toBeLessThan(events.indexOf('stdout'));

    search.mockRestore();
    const normal = await cli('scrape', '--source', 'fake-alpha');
    expect(normal.exitCode).toBe(0);
    expect(normal.stderr).not.toContain('opt-in restricted source');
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
    for (const source of ['', ',']) {
      const invalid = await cli('scrape', '--source', source);
      expect(invalid.exitCode).toBe(1);
      expect(invalid.stderr).toContain('--source needs at least one source');
    }
    expect((await cli('scrape', '--source', 'nope')).stderr).toContain('yajob sources');
    const disabled = await cli('scrape', '--source', 'fake-disabled');
    expect(disabled.stderr).toContain('ENABLED_JOB_SOURCES');
    const failed = await cli('scrape', '--source', 'fake-down');
    expect(failed.exitCode).toBe(1);
    expect(failed.stdout).toContain('failed');
    expect(failed.stderr).toContain('offline');
  });
});
