import { Injectable } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { jobSource, type JobSourceMetadata, type WorkMode } from '@yajob/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CoreModule } from '../src/core.module.js';
import { PrismaService } from '../src/database/index.js';
import {
  JobOfferStore,
  type JobSearch,
  RegisterJobProvider,
  ScrapeRunService,
  SEARCH_COMPLETE,
} from '../src/modules/discovery/index.js';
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
      expect(result.matchesSaved).toBe(false);
      expect(await db.prisma.jobOffer.count()).toBe(1);
      expect(await db.prisma.jobOfferMatch.count()).toBe(0);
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
      for (const postedWithinDays of [0, -1, 1.5, Number.NaN, Infinity, 1e20]) {
        await expect(scraper.resolveQuery(profile.id, { postedWithinDays })).rejects.toMatchObject({
          name: 'InvalidScrapeOverridesError',
          message: 'postedWithinDays must be a positive integer.',
        });
      }
      await expect(
        scraper.resolveQuery(profile.id, { includeKeywords: ['x'.repeat(101)] }),
      ).rejects.toThrow('is longer than 100 characters');
      await expect(scraper.resolveQuery(profile.id, { location: '!!!' })).rejects.toMatchObject({
        name: 'InvalidScrapeOverridesError',
        message: 'Location "!!!" has no letters or digits.',
      });
      await expect(
        scraper.resolveQuery(profile.id, { workModes: ['mars' as WorkMode] }),
      ).rejects.toMatchObject({
        name: 'InvalidScrapeOverridesError',
        message: 'Unknown work mode "mars". Use: onsite, hybrid, remote.',
      });
      const resolved = await scraper.resolveQuery(profile.id, {
        includeKeywords: [' React ', 'react', 'REACT', 'Front-end', 'front end', 'Vue'],
      });
      expect(resolved.profile.includeKeywords).toEqual(['React', 'Front-end', 'Vue']);
    } finally {
      await app.close();
      await db.cleanup();
    }
  });
  it('keeps a confirmed gone listing unpublished until detail confirms its return', async () => {
    const db = await createTestDatabase();
    process.env.DATABASE_URL = db.url;
    const full = fakeJob('fake-gone');
    const module = await Test.createTestingModule({
      imports: [
        CoreModule.forRoot({ logDestination: 'stderr' }),
        FakeJobSourceModule.register({ source: 'fake-gone', jobs: [fakeListing(full)] }),
      ],
    }).compile();
    const app = module.createNestApplication({ logger: false });
    try {
      await app.init();
      const profile = await db.prisma.searchProfile.create({
        data: {
          name: 'Test',
          includeKeywords: ['Frontend'],
          excludeKeywords: [],
          location: null,
          workModes: [],
        },
      });
      const scraper = app.get(ScrapeRunService);
      await scraper.scrape(profile.id, { sources: ['fake-gone'] });
      const gone = await db.prisma.jobOffer.findFirstOrThrow();
      expect(gone.unpublishedAt).not.toBeNull();
      const cooling = await scraper.scrape(profile.id, {
        sources: ['fake-gone'],
        fetchDetails: false,
      });
      expect(cooling.runs[0]).toMatchObject({ gone: 1, matched: 0, errorMessage: null });
      const old = new Date(Date.now() - 2 * 86_400_000);
      await db.prisma.jobOffer.update({
        where: { id: gone.id },
        data: { unpublishedAt: old, unpublishedCheckedAt: old },
      });
      const listing = await scraper.scrape(profile.id, {
        sources: ['fake-gone'],
        fetchDetails: false,
      });
      expect(listing.runs[0]).toMatchObject({
        gone: 0,
        unrecheckedUnpublished: 1,
        matched: 0,
        updated: 0,
        status: 'succeeded',
        errorMessage: null,
        note: '1 previously-unpublished posting could not be rechecked; detail fetching is disabled.',
      });
      const listingRunId = listing.runs[0]?.runId;
      if (listingRunId == null) throw new Error('Expected runId');
      expect(
        (await db.prisma.scrapeRun.findUniqueOrThrow({ where: { id: listingRunId } })).errorMessage,
      ).toBeNull();
      expect(
        (await db.prisma.jobOffer.findUniqueOrThrow({ where: { id: gone.id } })).unpublishedAt,
      ).not.toBeNull();
      expect(await db.prisma.jobOfferMatch.count()).toBe(0);
      const detail = vi
        .spyOn(FakeJobProvider.prototype, 'fetchDetail')
        .mockResolvedValue({ status: 'found', job: full });
      const returned = await scraper.scrape(profile.id, {
        sources: ['fake-gone'],
      });
      expect(detail).toHaveBeenCalledOnce();
      expect(returned.runs[0]).toMatchObject({ matched: 1, gone: 0 });
      expect(
        (await db.prisma.jobOffer.findUniqueOrThrow({ where: { id: gone.id } })).unpublishedAt,
      ).toBeNull();
      expect(await db.prisma.jobOfferMatch.count()).toBe(1);
      await db.prisma.jobOffer.update({
        where: { id: gone.id },
        data: { unpublishedAt: old, unpublishedCheckedAt: old },
      });
      vi.spyOn(FakeJobProvider.prototype, 'search').mockImplementation(async function* () {
        await Promise.resolve();
        yield full;
        return { complete: true };
      });
      const fullResult = await scraper.scrape(profile.id, {
        sources: ['fake-gone'],
        fetchDetails: false,
      });
      expect(fullResult.runs[0]?.matched).toBe(1);
      expect(
        (await db.prisma.jobOffer.findUniqueOrThrow({ where: { id: gone.id } })).unpublishedAt,
      ).toBeNull();
    } finally {
      await app.close();
      await db.cleanup();
    }
  });
  it('applies stored full detail when fetchDetails is false without calling fetchDetail', async () => {
    const db = await createTestDatabase();
    process.env.DATABASE_URL = db.url;
    const onsiteFull = fakeJob('fake-cached', {
      externalId: 'rejected-by-stored-detail',
      title: 'Frontend Developer',
      workMode: 'onsite',
    });
    const matchedFull = fakeJob('fake-cached', {
      externalId: 'matched-in-desc',
      title: 'Product Engineer',
      tags: [],
      workMode: 'remote',
      description: { html: '<p>Build Frontend apps with React</p>', text: null },
    });
    const module = await Test.createTestingModule({
      imports: [
        CoreModule.forRoot({ logDestination: 'stderr' }),
        FakeJobSourceModule.register({
          source: 'fake-cached',
          jobs: [fakeListing({ ...onsiteFull, workMode: null }), fakeListing(matchedFull)],
          details: {
            'rejected-by-stored-detail': onsiteFull,
            'matched-in-desc': matchedFull,
          },
        }),
      ],
    }).compile();
    const app = module.createNestApplication({ logger: false });
    try {
      await app.init();
      const seedProfile = await db.prisma.searchProfile.create({
        data: {
          name: 'Seed',
          includeKeywords: ['Frontend'],
          excludeKeywords: [],
          location: null,
          workModes: [],
        },
      });
      const scraper = app.get(ScrapeRunService);
      // First run with fetchDetails: true caches full detail for both postings.
      await scraper.scrape(seedProfile.id, { sources: ['fake-cached'], fetchDetails: true });

      const profile = await db.prisma.searchProfile.create({
        data: {
          name: 'RemoteFrontend',
          includeKeywords: ['Frontend'],
          excludeKeywords: [],
          location: null,
          workModes: ['remote'],
        },
      });
      const detailSpy = vi.spyOn(FakeJobProvider.prototype, 'fetchDetail');
      const result = await scraper.scrape(profile.id, {
        sources: ['fake-cached'],
        fetchDetails: false,
      });
      expect(detailSpy).not.toHaveBeenCalled();
      expect(result.runs[0]).toMatchObject({
        found: 2,
        matched: 1,
        rejected: { work_mode: 1 },
        detailsFetched: 0,
      });
      const matches = await db.prisma.jobOfferMatch.findMany({
        where: { searchProfileId: profile.id },
        include: { jobOffer: true },
      });
      expect(matches.map((match) => match.jobOffer.externalId)).toEqual(['matched-in-desc']);
    } finally {
      await app.close();
      await db.cleanup();
    }
  });
  it('saves matches when overrides match the profile or narrow age, and skips them when criteria change', async () => {
    const db = await createTestDatabase();
    process.env.DATABASE_URL = db.url;
    const module = await Test.createTestingModule({
      imports: [
        CoreModule.forRoot({ logDestination: 'stderr' }),
        FakeJobSourceModule.register({
          source: 'fake-matches',
          jobs: [fakeJob('fake-matches', { published: null })],
        }),
      ],
    }).compile();
    const app = module.createNestApplication({ logger: false });
    try {
      await app.init();
      const profile = await db.prisma.searchProfile.create({
        data: {
          name: 'Test',
          includeKeywords: ['Frontend'],
          excludeKeywords: [],
          location: null,
          workModes: [],
        },
      });
      const scraper = app.get(ScrapeRunService);
      for (const overrides of [
        { includeKeywords: ['Developer'] },
        { location: 'Chile' },
        { workModes: ['remote'] as const },
      ]) {
        const result = await scraper.scrape(profile.id, { sources: ['fake-matches'], overrides });
        expect(result.matchesSaved).toBe(false);
        expect(result.runs[0]?.matched).toBe(1);
        expect(await db.prisma.jobOfferMatch.count()).toBe(0);
        const runId = result.runs[0]?.runId;
        if (runId === null || runId === undefined) throw new Error('Expected recorded scrape run');
        expect(
          (await db.prisma.scrapeRun.findUniqueOrThrow({ where: { id: runId } })).searchProfileId,
        ).toBeNull();
      }
      for (const overrides of [
        { includeKeywords: ['  frontend  '] },
        { location: '   ' },
        { workModes: [] as const },
        { postedWithinDays: 1 },
      ]) {
        await db.prisma.jobOfferMatch.deleteMany();
        const result = await scraper.scrape(profile.id, { sources: ['fake-matches'], overrides });
        expect(result.matchesSaved).toBe(true);
        const match = await db.prisma.jobOfferMatch.findFirstOrThrow();
        expect(match.matchedKeywords).toEqual(['Frontend']);
        const runId = result.runs[0]?.runId;
        if (runId === null || runId === undefined) throw new Error('Expected recorded scrape run');
        expect(
          (await db.prisma.scrapeRun.findUniqueOrThrow({ where: { id: runId } })).searchProfileId,
        ).toBe(profile.id);
      }
    } finally {
      await app.close();
      await db.cleanup();
    }
  });
  it('does not count a rejected fetched detail as a duplicate', async () => {
    const db = await createTestDatabase();
    process.env.DATABASE_URL = db.url;
    const alpha = fakeJob('fake-first');
    const beta = fakeJob('fake-second', { workMode: 'onsite' });
    const module = await Test.createTestingModule({
      imports: [
        CoreModule.forRoot({ logDestination: 'stderr' }),
        FakeJobSourceModule.register({ source: 'fake-first', jobs: [alpha] }),
        FakeJobSourceModule.register({
          source: 'fake-second',
          jobs: [fakeListing({ ...beta, workMode: 'remote' })],
          details: { 'job-1': beta },
        }),
        FakeJobSourceModule.register({
          source: 'fake-third',
          jobs: [fakeListing(fakeJob('fake-third'))],
        }),
      ],
    }).compile();
    const app = module.createNestApplication({ logger: false });
    try {
      await app.init();
      const profile = await db.prisma.searchProfile.create({
        data: {
          name: 'Test',
          includeKeywords: ['Frontend'],
          excludeKeywords: ['Internship'],
          location: null,
          workModes: ['remote'],
        },
      });
      const result = await app
        .get(ScrapeRunService)
        .scrape(profile.id, { sources: ['fake-first', 'fake-second', 'fake-third'] });
      expect(result.runs[1]).toMatchObject({ matched: 0, inserted: 1, duplicates: 0 });
      expect(
        (await db.prisma.jobOffer.findFirstOrThrow({ where: { source: 'fake-second' } }))
          .duplicateOfId,
      ).not.toBeNull();
      expect(result.runs[2]).toMatchObject({ matched: 0, inserted: 1, gone: 1, duplicates: 0 });
      expect(
        (await db.prisma.jobOffer.findFirstOrThrow({ where: { source: 'fake-third' } }))
          .duplicateOfId,
      ).not.toBeNull();
    } finally {
      await app.close();
      await db.cleanup();
    }
  });
  it('skips stored-state lookup for providers without fetchDetail', async () => {
    const db = await createTestDatabase();
    process.env.DATABASE_URL = db.url;
    const matched = fakeListing(fakeJob('fake-no-detail', { externalId: 'match-1' }));
    const rejected = fakeListing(
      fakeJob('fake-no-detail', { externalId: 'reject-1', title: 'Backend Engineer', tags: [] }),
    );
    @RegisterJobProvider()
    @Injectable()
    class ListingWithoutDetailProvider {
      readonly metadata: JobSourceMetadata = {
        source: jobSource('fake-no-detail'),
        displayName: 'No Detail',
        url: 'https://no-detail.example',
        restriction: null,
        serverFilters: ['location'],
        staleAfterHours: null,
      };
      async *search(): JobSearch {
        await Promise.resolve();
        yield matched;
        yield rejected;
        return SEARCH_COMPLETE;
      }
    }
    const module = await Test.createTestingModule({
      imports: [CoreModule.forRoot({ logDestination: 'stderr' })],
      providers: [ListingWithoutDetailProvider],
    }).compile();
    const app = module.createNestApplication({ logger: false });
    try {
      await app.init();
      const profile = await db.prisma.searchProfile.create({
        data: {
          name: 'Test',
          includeKeywords: ['Frontend'],
          excludeKeywords: [],
          location: null,
          workModes: [],
        },
      });
      const findDetailState = vi.spyOn(JobOfferStore.prototype, 'findDetailState');
      const result = await app
        .get(ScrapeRunService)
        .scrape(profile.id, { sources: ['fake-no-detail'], fetchDetails: false });
      expect(findDetailState).not.toHaveBeenCalled();
      expect(result.runs[0]).toMatchObject({
        found: 2,
        matched: 1,
        inserted: 1,
        rejected: { keywords: 1 },
      });
      expect(await db.prisma.jobOffer.count()).toBe(1);
    } finally {
      await app.close();
      await db.cleanup();
    }
  });
  it('does not count a duplicate when saving the match fails', async () => {
    const db = await createTestDatabase();
    process.env.DATABASE_URL = db.url;
    const module = await Test.createTestingModule({
      imports: [
        CoreModule.forRoot({ logDestination: 'stderr' }),
        FakeJobSourceModule.register({ source: 'fake-first', jobs: [fakeJob('fake-first')] }),
        FakeJobSourceModule.register({ source: 'fake-second', jobs: [fakeJob('fake-second')] }),
      ],
    }).compile();
    const app = module.createNestApplication({ logger: false });
    try {
      await app.init();
      const profile = await db.prisma.searchProfile.create({
        data: {
          name: 'Test',
          includeKeywords: ['Frontend'],
          excludeKeywords: [],
          location: null,
          workModes: [],
        },
      });
      const prisma = app.get(PrismaService);
      const originalUpsert = prisma.jobOfferMatch.upsert.bind(prisma.jobOfferMatch);
      let calls = 0;
      vi.spyOn(prisma.jobOfferMatch, 'upsert').mockImplementation(((args: unknown) => {
        calls += 1;
        if (calls === 2) return Promise.reject(new Error('match write failed'));
        return originalUpsert(args as Parameters<typeof originalUpsert>[0]);
      }) as typeof prisma.jobOfferMatch.upsert);
      const result = await app
        .get(ScrapeRunService)
        .scrape(profile.id, { sources: ['fake-first', 'fake-second'] });
      expect(result.runs[1]).toMatchObject({ matched: 1, inserted: 1, duplicates: 0, errors: 1 });
    } finally {
      await app.close();
      await db.cleanup();
    }
  });
});
