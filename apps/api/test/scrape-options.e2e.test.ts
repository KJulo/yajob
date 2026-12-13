import { Test } from '@nestjs/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CoreModule } from '../src/core.module.js';
import { ScrapeRunService } from '../src/modules/discovery/index.js';
import { createTestDatabase } from './database.js';
import { fakeJob, fakeListing, FakeJobProvider, FakeJobSourceModule } from './fake-job-provider.js';

describe('scrape options', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    process.env.DATABASE_URL = 'file::memory:';
  });
  it('applies overrides to both query and filters without changing the profile', async () => {
    const db = await createTestDatabase();
    process.env.DATABASE_URL = db.url;
    const recent = new Date();
    const jobs = [
      fakeJob('fake-options', {
        title: 'Backend Engineer',
        published: { at: recent, precision: 'instant' },
      }),
      fakeJob('fake-options', {
        externalId: 'onsite',
        title: 'Backend Engineer',
        workMode: 'onsite',
        published: { at: recent, precision: 'instant' },
      }),
      fakeJob('fake-options', {
        externalId: 'old',
        title: 'Backend Engineer',
        published: { at: new Date(0), precision: 'instant' },
      }),
      fakeJob('fake-options', {
        externalId: 'wrong',
        title: 'Frontend Developer',
        tags: [],
        description: null,
        published: { at: recent, precision: 'instant' },
      }),
    ];
    const module = await Test.createTestingModule({
      imports: [
        CoreModule.forRoot({ logDestination: 'stderr' }),
        FakeJobSourceModule.register({ source: 'fake-options', jobs }),
      ],
    }).compile();
    const app = module.createNestApplication({ logger: false });
    try {
      await app.init();
      const profile = await db.prisma.searchProfile.create({
        data: {
          name: 'Original',
          includeKeywords: ['Frontend'],
          excludeKeywords: [],
          location: null,
          workModes: [],
        },
      });
      const spy = vi.spyOn(FakeJobProvider.prototype, 'search');
      const result = await app.get(ScrapeRunService).scrape(profile.id, {
        sources: ['fake-options'],
        overrides: {
          includeKeywords: ['  Backend  ', '  '],
          location: '  Chile  ',
          workModes: ['remote'],
          postedWithinDays: 1,
        },
      });
      expect(result.query).toMatchObject({
        location: 'Chile',
        workModes: ['remote'],
        postedWithinDays: 1,
      });
      expect(result.query.keywords).toContain('backend');
      expect(result.query.keywords).not.toContain('frontend');
      expect(spy.mock.calls[0]?.[0]).toEqual(result.query);
      expect(result.runs[0]).toMatchObject({
        found: 4,
        matched: 1,
        rejected: { work_mode: 1, posted_within: 1, keywords: 1 },
      });
      expect(
        (await db.prisma.searchProfile.findUniqueOrThrow({ where: { id: profile.id } }))
          .includeKeywords,
      ).toEqual(['Frontend']);
    } finally {
      await app.close();
      await db.cleanup();
    }
  });
  it('skips detail and counts a stored duplicate', async () => {
    const db = await createTestDatabase();
    process.env.DATABASE_URL = db.url;
    const alpha = fakeJob('fake-first');
    const beta = fakeJob('fake-second');
    const module = await Test.createTestingModule({
      imports: [
        CoreModule.forRoot({ logDestination: 'stderr' }),
        FakeJobSourceModule.register({ source: 'fake-first', jobs: [alpha] }),
        FakeJobSourceModule.register({
          source: 'fake-second',
          jobs: [fakeListing(beta)],
          details: { 'job-1': beta },
        }),
      ],
    }).compile();
    const app = module.createNestApplication({ logger: false });
    try {
      await app.init();
      const profile = await db.prisma.searchProfile.create({
        data: {
          name: 'Frontend',
          includeKeywords: ['Frontend'],
          excludeKeywords: [],
          location: null,
          workModes: [],
        },
      });
      const detail = vi.spyOn(FakeJobProvider.prototype, 'fetchDetail');
      const result = await app
        .get(ScrapeRunService)
        .scrape(profile.id, { sources: ['fake-first', 'fake-second'], fetchDetails: false });
      expect(detail).not.toHaveBeenCalled();
      expect(result.runs.map((run) => run.duplicates)).toEqual([0, 1]);
      const again = await app
        .get(ScrapeRunService)
        .scrape(profile.id, { sources: ['fake-first', 'fake-second'], fetchDetails: false });
      expect(again.runs.map((run) => [run.updated, run.duplicates])).toEqual([
        [1, 0],
        [1, 1],
      ]);
      expect(
        (await db.prisma.jobOffer.findFirst({ where: { source: 'fake-second' } }))?.detailFetchedAt,
      ).toBeNull();
    } finally {
      await app.close();
      await db.cleanup();
    }
  });
  it('normalizes blank locations and rejects empty and overlapping keyword overrides', async () => {
    const db = await createTestDatabase();
    process.env.DATABASE_URL = db.url;
    const module = await Test.createTestingModule({
      imports: [CoreModule.forRoot({ logDestination: 'stderr' })],
    }).compile();
    const app = module.createNestApplication({ logger: false });
    try {
      await app.init();
      const profile = await db.prisma.searchProfile.create({
        data: {
          name: 'Test',
          includeKeywords: ['Backend'],
          excludeKeywords: ['Full Stack Developer'],
          location: 'Chile',
          workModes: [],
        },
      });
      const scraper = app.get(ScrapeRunService);
      expect(
        (await scraper.resolveQuery(profile.id, { location: '   ' })).query.location,
      ).toBeNull();
      await expect(
        scraper.resolveQuery(profile.id, { includeKeywords: [' ', ''] }),
      ).rejects.toThrow('at least one keyword');
      await expect(
        scraper.resolveQuery(profile.id, { includeKeywords: [' Fullstack Developer '] }),
      ).rejects.toThrow('Full Stack Developer');
    } finally {
      await app.close();
      await db.cleanup();
    }
  });
});
