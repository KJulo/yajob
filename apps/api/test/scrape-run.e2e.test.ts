import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/database/index.js';
import { JobProviderError, ScrapeRunService } from '../src/modules/discovery/index.js';
import { applyMigrations } from './database.js';
import { fakeJob, FakeJobSourceModule, fakeListing } from './fake-job-provider.js';

// Acceptance test of the scrape orchestrator (YAJ-16): the whole application, fake job sources and
// an in-memory SQLite database (`DATABASE_URL=file::memory:`, set by `test/setup.ts`) with the
// migrations applied. One run goes through every step: create the runs, search each source,
// filter, fetch details, deduplicate, persist and record the metrics, while a broken source and a
// dead one do not stop the others.

// A job posted on two boards: same title, company and location, so cross-source dedup links them.
const SHARED = {
  title: 'Senior Frontend Developer',
  company: { name: 'Acme SpA', url: null },
  locationRaw: 'Santiago, Chile',
  locations: [{ city: 'Santiago', region: null, country: 'Chile' }],
};

const alphaShared = fakeJob('fake-alpha', { externalId: 'alpha-1', ...SHARED });
const alphaFullstack = fakeJob('fake-alpha', {
  externalId: 'alpha-2',
  title: 'Desarrollador Full Stack',
  company: { name: 'Beta Labs', url: null },
  workMode: 'hybrid',
});
// Left out by the filters: no keyword, an excluded keyword, and a work mode the profile rejects.
const alphaOffTopic = fakeJob('fake-alpha', {
  externalId: 'alpha-3',
  title: 'Accountant',
  description: { html: '<p>Spreadsheets.</p>', text: null },
  tags: [],
});
const alphaInternship = fakeJob('fake-alpha', {
  externalId: 'alpha-4',
  title: 'Frontend Developer Internship',
});
const alphaOnsite = fakeJob('fake-alpha', { externalId: 'alpha-5', workMode: 'onsite' });

// A two-phase source: listing cards whose details are fetched before storing.
const betaShared = fakeJob('fake-beta', {
  externalId: 'beta-1',
  ...SHARED,
  workMode: null,
  description: { html: '<p>React and TypeScript.</p>', text: null },
});
const betaGone = fakeJob('fake-beta', { externalId: 'beta-2', title: 'Frontend Engineer' });

const brokenFirst = fakeJob('fake-broken', {
  externalId: 'broken-1',
  title: 'Fullstack Developer',
  company: { name: 'Gamma', url: null },
});

describe('scrape orchestrator (end to end)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let scraper: ScrapeRunService;
  let profileId: string;

  beforeEach(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        AppModule,
        FakeJobSourceModule.register({
          source: 'fake-alpha',
          jobs: [alphaShared, alphaFullstack, alphaOffTopic, alphaInternship, alphaOnsite],
        }),
        FakeJobSourceModule.register({
          source: 'fake-beta',
          jobs: [fakeListing(betaShared), fakeListing(betaGone)],
          details: { 'beta-1': betaShared },
        }),
        FakeJobSourceModule.register({
          source: 'fake-broken',
          jobs: [brokenFirst],
          end: new JobProviderError(fakeJob('fake-broken').source, 'transient', 'connection reset'),
        }),
        FakeJobSourceModule.register({
          source: 'fake-down',
          jobs: [],
          end: new JobProviderError(fakeJob('fake-down').source, 'blocked', 'HTTP 403'),
        }),
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();

    prisma = app.get(PrismaService);
    await applyMigrations(prisma);
    scraper = app.get(ScrapeRunService);

    const profile = await prisma.searchProfile.create({
      data: {
        name: 'Fullstack / Frontend',
        includeKeywords: ['Frontend Developer', 'Fullstack Developer'],
        excludeKeywords: ['Internship'],
        location: null,
        workModes: ['remote', 'hybrid'],
      },
    });
    profileId = profile.id;
  });

  afterEach(async () => {
    await app.close();
  });

  it('runs every source, isolates failures and persists deduplicated matches with metrics', async () => {
    const result = await scraper.scrape(profileId, {
      sources: ['fake-alpha', 'fake-down', 'fake-broken', 'fake-beta'],
    });

    // One run per source, in order, each with its own status and metrics.
    expect(result.runs.map(({ source, status }) => [source, status])).toEqual([
      ['fake-alpha', 'succeeded'],
      ['fake-down', 'failed'],
      ['fake-broken', 'partial'],
      ['fake-beta', 'succeeded'],
    ]);
    expect(result.query.keywords).toEqual(
      expect.arrayContaining(['frontend developer', 'fullstack developer', 'full stack developer']),
    );

    const runs = await prisma.scrapeRun.findMany({ orderBy: { startedAt: 'asc' } });
    const bySource = new Map(runs.map((run) => [run.source, run]));
    expect(runs).toHaveLength(4);
    expect(runs.every((run) => run.searchProfileId === profileId)).toBe(true);
    expect(runs.every((run) => run.finishedAt !== null)).toBe(true);

    expect(bySource.get('fake-alpha')).toMatchObject({
      status: 'succeeded',
      found: 5,
      inserted: 2,
      updated: 0,
      errors: 0,
      errorMessage: null,
    });
    expect(bySource.get('fake-down')).toMatchObject({
      status: 'failed',
      found: 0,
      inserted: 0,
      errors: 1,
      errorMessage: 'Search stopped (blocked): fake-down: HTTP 403',
    });
    // The jobs a source yielded before failing are kept.
    expect(bySource.get('fake-broken')).toMatchObject({
      status: 'partial',
      found: 1,
      inserted: 1,
      errors: 1,
      errorMessage: 'Search stopped (error): fake-broken: connection reset',
    });
    expect(bySource.get('fake-beta')).toMatchObject({
      status: 'succeeded',
      found: 2,
      inserted: 1,
      updated: 0,
      errors: 0,
    });
    // The off-topic job and the excluded internship fail the keywords, the on-site job the modes.
    expect(result.runs[0]?.rejected).toEqual({
      keywords: 2,
      work_mode: 1,
      location: 0,
      posted_within: 0,
    });

    const offers = await prisma.jobOffer.findMany({ orderBy: { externalId: 'asc' } });
    expect(offers.map((offer) => offer.externalId)).toEqual([
      'alpha-1',
      'alpha-2',
      'beta-1',
      'broken-1',
    ]);
    const alphaRow = offers.find((offer) => offer.externalId === 'alpha-1');
    const betaRow = offers.find((offer) => offer.externalId === 'beta-1');
    // Cross-source duplicates are linked, not dropped: each source keeps its own row and URL.
    expect(alphaRow?.duplicateOfId).toBeNull();
    expect(betaRow?.duplicateOfId).toBe(alphaRow?.id);
    // The listing got its detail merged before it was stored.
    expect(betaRow).toMatchObject({
      description: '<p>React and TypeScript.</p>',
      seniority: 'Senior',
    });
    expect(betaRow?.detailFetchedAt).toEqual(bySource.get('fake-beta')?.startedAt);
    expect(betaRow?.lastSeenAt).toEqual(bySource.get('fake-beta')?.startedAt);

    // Every stored job is a match of the profile, with the keyword engine's results.
    const matches = await prisma.jobOfferMatch.findMany({
      include: { jobOffer: { select: { externalId: true } } },
      orderBy: { jobOffer: { externalId: 'asc' } },
    });
    expect(
      matches.map((match) => [
        match.jobOffer.externalId,
        match.searchProfileId,
        match.matchedKeywords,
        match.relevanceScore,
      ]),
    ).toEqual([
      ['alpha-1', profileId, ['Frontend Developer'], 1],
      ['alpha-2', profileId, ['Fullstack Developer'], 1],
      ['beta-1', profileId, ['Frontend Developer'], 1],
      ['broken-1', profileId, ['Fullstack Developer'], 1],
    ]);
  });

  it('refreshes stored jobs on the next run without fetching their details again', async () => {
    await scraper.scrape(profileId, { sources: ['fake-alpha', 'fake-beta'] });
    const before = await prisma.jobOfferMatch.findMany({ orderBy: { jobOfferId: 'asc' } });

    const second = await scraper.scrape(profileId, { sources: ['fake-alpha', 'fake-beta'] });

    expect(
      second.runs.map(({ source, status, inserted, updated, detailsFetched }) => ({
        source,
        status,
        inserted,
        updated,
        detailsFetched,
      })),
    ).toEqual([
      { source: 'fake-alpha', status: 'succeeded', inserted: 0, updated: 2, detailsFetched: 0 },
      // beta-1 is stored at full detail, so only the never-stored beta-2 is fetched again.
      { source: 'fake-beta', status: 'succeeded', inserted: 0, updated: 1, detailsFetched: 1 },
    ]);
    expect(await prisma.jobOffer.count()).toBe(3);
    expect(await prisma.scrapeRun.count()).toBe(4);

    const after = await prisma.jobOfferMatch.findMany({ orderBy: { jobOfferId: 'asc' } });
    expect(after.map((match) => match.firstMatchedAt)).toEqual(
      before.map((match) => match.firstMatchedAt),
    );
    for (const [index, match] of after.entries()) {
      expect(match.lastMatchedAt.getTime()).toBeGreaterThanOrEqual(
        before[index]?.lastMatchedAt.getTime() ?? Number.POSITIVE_INFINITY,
      );
    }
  });
});
