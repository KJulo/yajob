import { setTimeout as delay } from 'node:timers/promises';

import { Logger } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { type FullJob, jobSource, type NormalizedJob, type SearchQuery } from '@yajob/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestDatabase, type TestDatabase } from '../../../../test/database.js';
import {
  fakeJob,
  FakeJobProvider,
  fakeListing,
  searchContext,
  testConfigModule,
} from '../../../../test/fake-job-provider.js';
import { DatabaseModule, Prisma, PrismaService } from '../../../database/index.js';
import { CANONICAL_URL_NO_KEY, canonicalJobUrlKey } from '../../../http/index.js';
import { consumeSearch } from '../providers/consume-search.js';
import { computeJobFingerprint } from './fingerprint.js';
import { JobOfferStore } from './job-offer.store.js';

vi.mock('node:timers/promises', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:timers/promises')>();
  return { ...original, setTimeout: vi.fn(original.setTimeout) };
});

const T1 = new Date('2026-12-01T10:00:00.000Z');
const T2 = new Date('2026-12-01T12:00:00.000Z');
const T3 = new Date('2026-12-01T14:00:00.000Z');
const T4 = new Date('2026-12-01T16:00:00.000Z');

function knownError(code: string, cause?: object): Prisma.PrismaClientKnownRequestError {
  const error = new Prisma.PrismaClientKnownRequestError(`Prisma error ${code}`, {
    code,
    clientVersion: 'test',
  });
  if (cause !== undefined) Object.assign(error, { cause });
  return error;
}

describe('JobOfferStore', () => {
  let database: TestDatabase;
  let moduleRef: TestingModule;
  let store: JobOfferStore;

  beforeEach(async () => {
    database = await createTestDatabase();
    moduleRef = await Test.createTestingModule({
      imports: [testConfigModule({ DATABASE_URL: database.url }), DatabaseModule],
      providers: [JobOfferStore],
    }).compile();
    await moduleRef.init();
    store = moduleRef.get(JobOfferStore);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.mocked(delay).mockReset();
    await moduleRef.close();
    await database.cleanup();
  });

  it('writes and repairs canonical keys in bounded batches without activity', async () => {
    const job = fakeJob('getonbrd', {
      externalId: 'canonical',
      url: 'https://example.test/jobs/1?utm_x=y',
    });
    const inserted = await store.upsert(job, T1);
    expect(inserted.jobOffer.canonicalUrl).toBe(canonicalJobUrlKey('https://example.test/jobs/1'));
    await database.prisma.jobOffer.update({
      where: { id: inserted.jobOffer.id },
      data: { canonicalUrl: 'v0:old', updatedAt: T1 },
    });
    await database.prisma.jobOffer.create({
      data: {
        id: 'second',
        source: 'linkedin',
        externalId: 'second',
        url: 'https://example.test/jobs/2',
        title: 'Title',
        company: 'Company',
        updatedAt: T1,
      },
    });
    await store.repairCanonicalUrls(undefined, 1);
    const rows = await database.prisma.jobOffer.findMany({ orderBy: { id: 'asc' } });
    expect(rows.map((row) => row.canonicalUrl).sort()).toEqual([
      canonicalJobUrlKey('https://example.test/jobs/1'),
      canonicalJobUrlKey('https://example.test/jobs/2'),
    ]);
    expect(rows.every((row) => row.updatedAt.getTime() === T1.getTime())).toBe(true);
  });

  it('does not open a write transaction when no URL keys are stale', async () => {
    await database.prisma.jobOffer.create({
      data: {
        id: 'current',
        source: 'test',
        externalId: 'current',
        url: 'mailto:jobs@example.test',
        canonicalUrl: CANONICAL_URL_NO_KEY,
        title: 'Title',
        company: 'Company',
      },
    });
    const prisma = moduleRef.get(PrismaService);
    const transaction = vi.spyOn(prisma, '$transaction');
    await store.repairCanonicalUrls();
    expect(transaction).not.toHaveBeenCalled();
  });

  it('marks non-HTTP offers once and rejects invalid repair batch sizes', async () => {
    await database.prisma.jobOffer.create({
      data: {
        id: 'legacy',
        source: 'old',
        externalId: 'old',
        url: 'mailto:jobs@example.test',
        title: 'Title',
        company: 'Company',
        updatedAt: T1,
      },
    });
    await database.prisma.$executeRawUnsafe('CREATE TABLE repair_audit (id TEXT NOT NULL)');
    await database.prisma.$executeRawUnsafe(
      'CREATE TRIGGER audit_repair AFTER UPDATE OF canonicalUrl ON JobOffer BEGIN INSERT INTO repair_audit VALUES (NEW.id); END',
    );
    await store.repairCanonicalUrls();
    await store.repairCanonicalUrls();
    expect(
      await database.prisma.$queryRawUnsafe<{ id: string }[]>('SELECT id FROM repair_audit'),
    ).toEqual([{ id: 'legacy' }]);
    expect(
      await database.prisma.jobOffer.findUniqueOrThrow({ where: { id: 'legacy' } }),
    ).toMatchObject({ canonicalUrl: CANONICAL_URL_NO_KEY, updatedAt: T1 });
    await expect(store.repairCanonicalUrls(undefined, 0)).rejects.toThrow(RangeError);
    await expect(store.repairCanonicalUrls(undefined, -1)).rejects.toThrow(RangeError);
  });

  it('maps every NormalizedJob column and writes locations and fingerprint on insert', async () => {
    const job = fakeJob('getonbrd', {
      externalId: 'senior-frontend-acme',
      url: 'https://www.getonbrd.com/jobs/senior-frontend-acme',
      title: 'Senior Frontend Developer',
      company: { name: 'Acme Digital SpA', url: 'https://www.getonbrd.com/companies/acme-digital' },
      locationRaw: 'Santiago, Chile',
      locations: [
        { city: 'Santiago', region: null, country: 'Chile' },
        { city: null, region: 'South America', country: null },
      ],
      workMode: 'remote',
      seniority: { raw: 'Senior', level: 'senior' },
      salary: {
        raw: '$3,000 - $4,500 USD/month',
        min: 3000,
        max: 4500,
        currency: 'USD',
        period: 'month',
      },
      description: { html: '<p>Build web apps.</p>', text: 'Build web apps.' },
      tags: ['React', 'TypeScript'],
      published: { at: new Date('2026-11-30T15:30:00.000Z'), precision: 'instant' },
    });

    const result = await store.upsert(job, T1);

    expect(result.status).toBe('inserted');
    expect(result.jobOffer).toMatchObject({
      source: 'getonbrd',
      externalId: 'senior-frontend-acme',
      url: 'https://www.getonbrd.com/jobs/senior-frontend-acme',
      title: 'Senior Frontend Developer',
      company: 'Acme Digital SpA',
      companyUrl: 'https://www.getonbrd.com/companies/acme-digital',
      locationRaw: 'Santiago, Chile',
      workMode: 'remote',
      seniority: 'Senior',
      salaryRaw: '$3,000 - $4,500 USD/month',
      salaryMin: 3000,
      salaryMax: 4500,
      salaryCurrency: 'USD',
      salaryPeriod: 'month',
      description: '<p>Build web apps.</p>',
      tags: ['React', 'TypeScript'],
      publishedAt: new Date('2026-11-30T15:30:00.000Z'),
      publishedAtPrecision: 'instant',
      fingerprint: computeJobFingerprint(job),
      duplicateOfId: null,
      firstSeenAt: T1,
      lastSeenAt: T1,
      unpublishedAt: null,
    });
    expect(result.jobOffer.locations).toHaveLength(2);
    expect(
      result.jobOffer.locations.map(({ city, region, country }) => ({ city, region, country })),
    ).toEqual([
      { city: 'Santiago', region: null, country: 'Chile' },
      { city: null, region: 'South America', country: null },
    ]);
  });

  it('escapes plain-text-only descriptions as HTML when description.html is null', async () => {
    const job = fakeJob('getonbrd', {
      externalId: 'plain-text-job',
      description: { html: null, text: 'Use React & TypeScript <strict> "mode"' },
    });

    const result = await store.upsert(job, T1);

    expect(result.jobOffer.description).toBe(
      'Use React &amp; TypeScript &lt;strict&gt; &quot;mode&quot;',
    );
  });

  it('upserts the same (source, externalId) twice without creating duplicate rows and updates lastSeenAt', async () => {
    const job = fakeJob('getonbrd', { externalId: 'react-engineer-1' });

    const first = await store.upsert(job, T1);
    const second = await store.upsert(job, T2);
    const outOfOrder = await store.upsert(job, T1);

    expect(first.status).toBe('inserted');
    expect(second.status).toBe('updated');
    expect(second.jobOffer.id).toBe(first.jobOffer.id);
    expect(second.jobOffer.firstSeenAt).toEqual(T1);
    expect(second.jobOffer.lastSeenAt).toEqual(T2);
    // An older `seenAt` does not roll `lastSeenAt` backwards.
    expect(outOfOrder.jobOffer.lastSeenAt).toEqual(T2);

    const count = await database.prisma.jobOffer.count();
    expect(count).toBe(1);
  });

  it('clears unpublishedAt when a previously unpublished job is seen again', async () => {
    const job = fakeJob('linkedin', { externalId: '1000000011' });
    const inserted = await store.upsert(job, T1);

    await database.prisma.jobOffer.update({
      where: { id: inserted.jobOffer.id },
      data: { unpublishedAt: T2 },
    });

    const reseen = await store.upsert(job, T3);

    expect(reseen.status).toBe('updated');
    expect(reseen.jobOffer.unpublishedAt).toBeNull();
    expect(reseen.jobOffer.firstSeenAt).toEqual(T1);
    expect(reseen.jobOffer.lastSeenAt).toEqual(T3);
  });

  it('preserves non-null stored fields and locations on sparse updates (null-preserving merge)', async () => {
    const published = { at: new Date('2026-11-17T00:00:00.000Z'), precision: 'day' as const };
    const full = fakeJob('linkedin', {
      externalId: '1000000011',
      title: 'Senior Frontend Developer',
      company: { name: 'Example Corp', url: 'https://www.linkedin.com/company/example-corp' },
      locationRaw: 'Santiago, Chile',
      locations: [{ city: 'Santiago', region: null, country: 'Chile' }],
      workMode: 'hybrid',
      seniority: { raw: 'Mid-Senior level', level: 'senior' },
      salary: {
        raw: '€70,000/yr - €90,000/yr',
        min: 70_000,
        max: 90_000,
        currency: 'EUR',
        period: 'year',
      },
      description: { html: '<p>Full description.</p>', text: 'Full description.' },
      tags: ['React', 'TypeScript'],
      published,
    });

    const inserted = await store.upsert(full, T1);

    const sparseUpdate: NormalizedJob = {
      source: jobSource('linkedin'),
      externalId: '1000000011',
      url: 'https://www.linkedin.com/jobs/view/1000000011',
      detailLevel: 'listing',
      title: 'Senior Frontend Developer',
      company: { name: 'Example Corp', url: null },
      locationRaw: null,
      locations: [],
      workMode: null,
      seniority: null,
      employmentType: null,
      salary: null,
      description: null,
      tags: [],
      published: null,
    };

    const updated = await store.upsert(sparseUpdate, T2);

    expect(updated.status).toBe('updated');
    expect(updated.jobOffer).toMatchObject({
      id: inserted.jobOffer.id,
      companyUrl: 'https://www.linkedin.com/company/example-corp',
      locationRaw: 'Santiago, Chile',
      workMode: 'hybrid',
      seniority: 'Mid-Senior level',
      salaryRaw: '€70,000/yr - €90,000/yr',
      salaryMin: 70_000,
      salaryMax: 90_000,
      salaryCurrency: 'EUR',
      salaryPeriod: 'year',
      description: '<p>Full description.</p>',
      tags: ['React', 'TypeScript'],
      publishedAt: published.at,
      publishedAtPrecision: 'day',
      // Fingerprint stays computed from the merged effective fields (location preserved).
      fingerprint: inserted.jobOffer.fingerprint,
      firstSeenAt: T1,
      lastSeenAt: T2,
    });
    expect(updated.jobOffer.locations).toHaveLength(1);
    expect(updated.jobOffer.locations[0]?.city).toBe('Santiago');
  });

  it('replaces composite fields (salary, published) whole when populated on update', async () => {
    const initial = fakeJob('linkedin', {
      externalId: '1000000022',
      salary: {
        raw: '€70,000/yr - €90,000/yr',
        min: 70_000,
        max: 90_000,
        currency: 'EUR',
        period: 'year',
      },
      published: { at: new Date('2026-11-17T00:00:00.000Z'), precision: 'day' },
    });
    await store.upsert(initial, T1);

    const updated = await store.upsert(
      fakeJob('linkedin', {
        externalId: '1000000022',
        salary: {
          raw: '$80,000',
          min: 80_000,
          max: null,
          currency: null,
          period: null,
        },
        published: { at: new Date('2026-11-18T14:30:00.000Z'), precision: 'instant' },
      }),
      T2,
    );

    // Old `salaryMax`, `salaryCurrency` and `salaryPeriod` are NOT mixed into the new salary.
    expect(updated.jobOffer).toMatchObject({
      salaryRaw: '$80,000',
      salaryMin: 80_000,
      salaryMax: null,
      salaryCurrency: null,
      salaryPeriod: null,
      publishedAt: new Date('2026-11-18T14:30:00.000Z'),
      publishedAtPrecision: 'instant',
    });
  });

  it('writes JobOfferLocation rows idempotently and replaces them when changed', async () => {
    const jobWithDuplicateLocations = fakeJob('getonbrd', {
      externalId: 'loc-test',
      locations: [
        { city: 'Santiago', region: null, country: 'Chile' },
        { city: 'Santiago', region: null, country: 'Chile' },
        { city: 'Valparaíso', region: null, country: 'Chile' },
      ],
    });

    const first = await store.upsert(jobWithDuplicateLocations, T1);
    expect(first.jobOffer.locations).toHaveLength(2);
    const originalLocationIds = first.jobOffer.locations.map((loc) => loc.id).sort();

    // Upserting the same set (even in a different order) keeps the exact same rows without churn.
    const second = await store.upsert(
      fakeJob('getonbrd', {
        externalId: 'loc-test',
        locations: [
          { city: 'Valparaíso', region: null, country: 'Chile' },
          { city: 'Santiago', region: null, country: 'Chile' },
        ],
      }),
      T2,
    );
    expect(second.jobOffer.locations).toHaveLength(2);
    expect(second.jobOffer.locations.map((loc) => loc.id).sort()).toEqual(originalLocationIds);

    // Changing the location set replaces the rows cleanly.
    const third = await store.upsert(
      fakeJob('getonbrd', {
        externalId: 'loc-test',
        locations: [{ city: 'Berlin', region: null, country: 'Germany' }],
      }),
      T3,
    );
    expect(third.jobOffer.locations).toHaveLength(1);
    expect(third.jobOffer.locations[0]).toMatchObject({
      city: 'Berlin',
      region: null,
      country: 'Germany',
    });

    const totalLocationRows = await database.prisma.jobOfferLocation.count();
    expect(totalLocationRows).toBe(1);
  });

  describe('detail level and unpublishing', () => {
    it('sets detailFetchedAt for full jobs and never clears it on a listing refresh', async () => {
      const job = fakeJob('linkedin', { externalId: '42' });

      const listing = await store.upsert(fakeListing(job), T1);
      expect(listing.jobOffer.detailFetchedAt).toBeNull();
      expect(await store.findDetailState('linkedin', '42')).toMatchObject({
        id: listing.jobOffer.id,
        detailFetchedAt: null,
      });

      const full = await store.upsert(job, T2);
      expect(full.jobOffer.detailFetchedAt).toEqual(T2);

      const refreshed = await store.upsert(fakeListing(job), T3);
      expect(refreshed.jobOffer.detailFetchedAt).toEqual(T2);
      expect(refreshed.jobOffer.lastSeenAt).toEqual(T3);

      expect(await store.findDetailState('linkedin', 'missing')).toBeNull();
    });

    it('reports whether inserting an unpublished posting changed publication state', async () => {
      const job = fakeJob('linkedin', { externalId: '42' });
      expect((await store.insertUnpublished(job, T1)).changed).toBe(true);
      expect((await store.insertUnpublished(job, T2)).changed).toBe(false);
      const stored = await store.findDetailState('linkedin', '42');
      expect(stored?.unpublishedAt).toEqual(T1);
      expect(stored?.unpublishedCheckedAt).toEqual(T2);
    });

    it('marks a stored posting unpublished once and keeps the first date', async () => {
      await store.upsert(fakeJob('linkedin', { externalId: '42' }), T1);

      expect(await store.markUnpublished('linkedin', '42', T2)).toBe(true);
      expect(await store.markUnpublished('linkedin', '42', T3)).toBe(false);
      expect(await store.markUnpublished('linkedin', 'missing', T3)).toBe(false);

      const row = await database.prisma.jobOffer.findFirstOrThrow();
      expect(row.unpublishedAt).toEqual(T2);
    });
  });

  describe('cross-source deduplication (duplicateOfId)', () => {
    it('links a matching posting from a second source to the earliest-seen canonical row', async () => {
      const getonbrdJob = fakeJob('getonbrd', {
        externalId: 'sr-frontend-acme',
        title: 'Sr. Front-End Developer',
        company: { name: 'Acme Digital SpA', url: null },
        locationRaw: null,
        locations: [{ city: 'Santiago', region: null, country: 'Chile' }],
        workMode: 'remote',
      });
      const linkedinJob = fakeListing(
        fakeJob('linkedin', {
          externalId: '1000000001',
          title: 'Senior Frontend Developer (Remote)',
          company: { name: 'Acme Digital', url: null },
          locationRaw: 'Santiago, Santiago Metropolitan Region, Chile',
          locations: [
            { city: 'Santiago', region: 'Santiago Metropolitan Region', country: 'Chile' },
          ],
          workMode: null,
        }),
      );

      const first = await store.upsert(getonbrdJob, T1);
      const second = await store.upsert(linkedinJob, T2);

      expect(first.jobOffer.duplicateOfId).toBeNull();
      expect(second.jobOffer.fingerprint).toBe(first.jobOffer.fingerprint);
      expect(second.jobOffer.duplicateOfId).toBe(first.jobOffer.id);

      // Both rows are retained (linked, never discarded).
      expect(await database.prisma.jobOffer.count()).toBe(2);
    });

    it('points a third source directly to the canonical root instead of forming a chain', async () => {
      const first = await store.upsert(fakeJob('getonbrd', { externalId: 'job-1' }), T1);
      const second = await store.upsert(fakeJob('linkedin', { externalId: 'job-2' }), T2);
      const third = await store.upsert(fakeJob('indeed', { externalId: 'job-3' }), T3);

      expect(first.jobOffer.duplicateOfId).toBeNull();
      expect(second.jobOffer.duplicateOfId).toBe(first.jobOffer.id);
      expect(third.jobOffer.duplicateOfId).toBe(first.jobOffer.id);
    });

    it('never links jobs from different companies, titles or locations', async () => {
      const base = await store.upsert(
        fakeJob('getonbrd', {
          externalId: 'base-1',
          title: 'Senior Backend Engineer',
          company: { name: 'Acme SpA', url: null },
          locations: [{ city: 'Santiago', region: null, country: 'Chile' }],
        }),
        T1,
      );
      const otherCompany = await store.upsert(
        fakeJob('linkedin', {
          externalId: 'other-co',
          title: 'Senior Backend Engineer',
          company: { name: 'Beta Labs', url: null },
          locations: [{ city: 'Santiago', region: null, country: 'Chile' }],
        }),
        T2,
      );
      const otherTitle = await store.upsert(
        fakeJob('linkedin', {
          externalId: 'other-title',
          title: 'Junior Backend Engineer',
          company: { name: 'Acme', url: null },
          locations: [{ city: 'Santiago', region: null, country: 'Chile' }],
        }),
        T3,
      );
      const otherCity = await store.upsert(
        fakeJob('linkedin', {
          externalId: 'other-city',
          title: 'Senior Backend Engineer',
          company: { name: 'Acme', url: null },
          locations: [{ city: 'Berlin', region: null, country: 'Germany' }],
        }),
        T4,
      );

      expect(base.jobOffer.duplicateOfId).toBeNull();
      expect(otherCompany.jobOffer.duplicateOfId).toBeNull();
      expect(otherTitle.jobOffer.duplicateOfId).toBeNull();
      expect(otherCity.jobOffer.duplicateOfId).toBeNull();
    });

    it('chooses a later live posting over an earlier posting first seen gone', async () => {
      const gone = await store.insertUnpublished(fakeJob('getonbrd', { externalId: 'gone' }), T1);
      const live = await store.upsert(fakeJob('linkedin', { externalId: 'live' }), T2);

      expect(live.jobOffer.duplicateOfId).toBeNull();
      const refreshedGone = await database.prisma.jobOffer.findUniqueOrThrow({
        where: { id: gone.jobOffer.id },
      });
      expect(refreshedGone.duplicateOfId).toBe(live.jobOffer.id);
    });

    it('promotes a live duplicate when the root is unpublished', async () => {
      const root = await store.upsert(fakeJob('getonbrd', { externalId: 'root' }), T1);
      const other = await store.upsert(fakeJob('linkedin', { externalId: 'other' }), T2);

      expect(await store.markUnpublished('getonbrd', 'root', T3)).toBe(true);
      const rows = await database.prisma.jobOffer.findMany({ orderBy: { firstSeenAt: 'asc' } });
      expect(rows.map((row) => row.duplicateOfId)).toEqual([other.jobOffer.id, null]);
      expect(rows[0]?.id).toBe(root.jobOffer.id);
    });

    it('repairs an old unpublished root when it is checked again', async () => {
      const root = await store.upsert(fakeJob('getonbrd', { externalId: 'root' }), T1);
      const live = await store.upsert(fakeJob('linkedin', { externalId: 'live' }), T2);
      // Seed the pre-fix state: a gone canonical row still owns a live duplicate.
      await database.prisma.jobOffer.update({
        where: { id: root.jobOffer.id },
        data: { unpublishedAt: T3, unpublishedCheckedAt: T3 },
      });

      expect(await store.markUnpublished('getonbrd', 'root', T4)).toBe(false);
      const rows = await database.prisma.jobOffer.findMany({ orderBy: { firstSeenAt: 'asc' } });
      expect(rows.map((row) => row.duplicateOfId)).toEqual([live.jobOffer.id, null]);
      expect(rows[0]?.unpublishedAt).toEqual(T3);
      expect(rows[0]?.unpublishedCheckedAt).toEqual(T4);
    });

    it('repairs stale unpublished roots without rechecking them and leaves healthy gone groups alone', async () => {
      const root = await store.upsert(fakeJob('getonbrd', { externalId: 'root' }), T1);
      const live = await store.upsert(fakeJob('linkedin', { externalId: 'live' }), T2);
      await database.prisma.jobOffer.update({
        where: { id: root.jobOffer.id },
        data: { unpublishedAt: T3 },
      });
      const goneA = await store.insertUnpublished(
        fakeJob('getonbrd', { externalId: 'gone-a', title: 'Different title' }),
        T1,
      );
      const goneB = await store.insertUnpublished(
        fakeJob('linkedin', { externalId: 'gone-b', title: 'Different title' }),
        T2,
      );

      expect(await store.repairUnpublishedRoots()).toMatchObject({
        repaired: 1,
        failed: 0,
      });
      expect(await store.repairUnpublishedRoots()).toMatchObject({
        repaired: 0,
        failed: 0,
      });
      const rows = await database.prisma.jobOffer.findMany({
        where: {
          id: { in: [root.jobOffer.id, live.jobOffer.id, goneA.jobOffer.id, goneB.jobOffer.id] },
        },
      });
      const links = new Map(rows.map((row) => [row.id, row.duplicateOfId]));
      expect(links.get(root.jobOffer.id)).toBe(live.jobOffer.id);
      expect(links.get(live.jobOffer.id)).toBeNull();
      expect(links.get(goneA.jobOffer.id)).toBeNull();
      expect(links.get(goneB.jobOffer.id)).toBe(goneA.jobOffer.id);
    });

    it('repairs a gone root with a live same-source member and a gone duplicate', async () => {
      const root = await store.upsert(fakeJob('getonbrd', { externalId: 'a' }), T1);
      const live = await store.upsert(fakeJob('getonbrd', { externalId: 'b' }), T2);
      const gone = await store.upsert(fakeJob('linkedin', { externalId: 'c' }), T3);
      await database.prisma.jobOffer.updateMany({
        where: { id: { in: [root.jobOffer.id, gone.jobOffer.id] } },
        data: { unpublishedAt: T4 },
      });

      expect(await store.repairUnpublishedRoots()).toMatchObject({
        repaired: 1,
        failed: 0,
      });
      const rows = await database.prisma.jobOffer.findMany({ orderBy: { firstSeenAt: 'asc' } });
      expect(rows.map((row) => row.duplicateOfId)).toEqual([null, null, live.jobOffer.id]);
      expect(await store.repairUnpublishedRoots()).toMatchObject({
        repaired: 0,
        failed: 0,
      });
    });

    it('continues after a fingerprint group fails with an unclassified error', async () => {
      for (const title of ['First title', 'Second title']) {
        const root = await store.upsert(fakeJob('getonbrd', { externalId: title, title }), T1);
        await store.upsert(fakeJob('linkedin', { externalId: title, title }), T2);
        await database.prisma.jobOffer.update({
          where: { id: root.jobOffer.id },
          data: { unpublishedAt: T3 },
        });
      }
      const reconcile = store.reconcileGroup.bind(store);
      const spy = vi
        .spyOn(store, 'reconcileGroup')
        .mockRejectedValueOnce(new Error('bad data'))
        .mockImplementation(reconcile);
      expect(await store.repairUnpublishedRoots()).toEqual({
        repaired: 1,
        failed: 1,
        stoppedEarly: false,
      });
      expect(spy).toHaveBeenCalledTimes(2);
      expect(await store.repairUnpublishedRoots()).toEqual({
        repaired: 1,
        failed: 0,
        stoppedEarly: false,
      });
      spy.mockRestore();
    });

    it('pages distinct candidate fingerprints with groupBy and cursor without calling findFirst', async () => {
      const page1 = Array.from({ length: 500 }, (_, i) => ({
        fingerprint: String(i).padStart(4, '0'),
      }));
      const page2 = [{ fingerprint: '0500' }];
      const prisma = moduleRef.get(PrismaService);
      const findFirst = vi.spyOn(prisma.jobOffer, 'findFirst');
      const groupBy = vi
        .spyOn(prisma.jobOffer, 'groupBy')
        .mockResolvedValueOnce(page1 as never)
        .mockResolvedValueOnce(page2 as never);
      const find = vi
        .spyOn(prisma.jobOffer, 'findMany')
        .mockResolvedValueOnce(page1 as never)
        .mockResolvedValueOnce(page2 as never);
      const reconcile = vi.spyOn(store, 'reconcileGroup').mockResolvedValue();
      expect(await store.repairUnpublishedRoots()).toMatchObject({
        repaired: 501,
        failed: 0,
      });
      expect(findFirst).not.toHaveBeenCalled();
      expect(groupBy).toHaveBeenCalledTimes(2);
      expect(find).toHaveBeenCalledTimes(2);
      expect(groupBy.mock.calls[0]?.[0]).toMatchObject({
        by: ['fingerprint'],
        where: { fingerprint: { not: null } },
        orderBy: { fingerprint: 'asc' },
        take: 500,
      });
      expect(find.mock.calls[0]?.[0]?.where?.fingerprint).toEqual({
        in: page1.map((row) => row.fingerprint),
      });
      expect(groupBy.mock.calls[1]?.[0]).toMatchObject({
        by: ['fingerprint'],
        where: { fingerprint: { gt: '0499' } },
        orderBy: { fingerprint: 'asc' },
        take: 500,
      });
      expect(find.mock.calls[1]?.[0]?.where?.fingerprint).toEqual({ in: ['0500'] });
      expect(reconcile).toHaveBeenCalledTimes(501);
      reconcile.mockRestore();
    });

    it('pages distinct fingerprints across multiple duplicates per group and repaired page boundaries', async () => {
      const totalGroups = 5;
      const duplicatesPerGroup = 3;
      const roots = Array.from({ length: totalGroups }, (_, i) => {
        const key = String(i).padStart(2, '0');
        return {
          id: `root-${key}`,
          source: 'getonbrd',
          externalId: `root-${key}`,
          url: `https://example.com/root-${key}`,
          title: `Role ${key}`,
          company: 'Acme',
          fingerprint: `fp-${key}`,
          firstSeenAt: T1,
          lastSeenAt: T1,
          unpublishedAt: T3,
        };
      });
      const duplicates = roots.flatMap((root, i) => {
        const key = String(i).padStart(2, '0');
        return Array.from({ length: duplicatesPerGroup }, (_, j) => ({
          id: `dup-${key}-${String(j)}`,
          source: `source-${String(j)}`,
          externalId: `dup-${key}-${String(j)}`,
          url: `https://example.com/dup-${key}-${String(j)}`,
          title: `Role ${key}`,
          company: 'Acme',
          fingerprint: `fp-${key}`,
          duplicateOfId: root.id,
          firstSeenAt: new Date(T2.getTime() + j * 1000),
          lastSeenAt: new Date(T2.getTime() + j * 1000),
          unpublishedAt: j === 0 ? null : T3,
        }));
      });
      await database.prisma.jobOffer.createMany({ data: roots });
      await database.prisma.jobOffer.createMany({ data: duplicates });
      const prisma = moduleRef.get(PrismaService);
      const findFirst = vi.spyOn(prisma.jobOffer, 'findFirst');
      const groupBy = vi.spyOn(prisma.jobOffer, 'groupBy');

      expect(await store.repairUnpublishedRoots(undefined, 2)).toMatchObject({
        repaired: totalGroups,
        failed: 0,
      });
      expect(findFirst).not.toHaveBeenCalled();
      expect(groupBy).toHaveBeenCalledTimes(3);

      const rows = await database.prisma.jobOffer.findMany();
      const links = new Map(rows.map((row) => [row.id, row.duplicateOfId]));
      for (let i = 0; i < totalGroups; i++) {
        const key = String(i).padStart(2, '0');
        const liveId = `dup-${key}-0`;
        expect(links.get(liveId)).toBeNull();
        expect(links.get(`root-${key}`)).toBe(liveId);
        expect(links.get(`dup-${key}-1`)).toBe(liveId);
        expect(links.get(`dup-${key}-2`)).toBe(liveId);
      }
    });

    it('rejects chunkSize less than 1', async () => {
      await expect(store.repairUnpublishedRoots(undefined, 0)).rejects.toBeInstanceOf(RangeError);
      await expect(store.repairUnpublishedRoots(undefined, -1)).rejects.toBeInstanceOf(RangeError);
      await expect(store.repairUnpublishedRoots(undefined, 1.5)).rejects.toBeInstanceOf(RangeError);
    });

    it('pauses retried repair reads with the abort signal', async () => {
      vi.mocked(delay).mockResolvedValue(undefined);
      const prisma = moduleRef.get(PrismaService);
      const controller = new AbortController();
      vi.spyOn(prisma.jobOffer, 'groupBy')
        .mockRejectedValueOnce(new Error('SQLITE_BUSY'))
        .mockResolvedValueOnce([] as never);
      expect(await store.repairUnpublishedRoots(controller.signal)).toEqual({
        repaired: 0,
        failed: 0,
        stoppedEarly: false,
      });
      expect(delay).toHaveBeenCalledWith(expect.any(Number), undefined, {
        signal: controller.signal,
      });
    });

    it('completes a pass whose candidate query fails once with SQLITE_BUSY on every chunk', async () => {
      vi.mocked(delay).mockResolvedValue(undefined);
      const chunk = (prefix: string) => [
        { fingerprint: `${prefix}-0` },
        { fingerprint: `${prefix}-1` },
      ];
      const prisma = moduleRef.get(PrismaService);
      const groupBy = vi
        .spyOn(prisma.jobOffer, 'groupBy')
        .mockRejectedValueOnce(new Error('SQLITE_BUSY'))
        .mockResolvedValueOnce(chunk('a') as never)
        .mockRejectedValueOnce(new Error('SQLITE_BUSY'))
        .mockResolvedValueOnce(chunk('b') as never)
        .mockRejectedValueOnce(new Error('SQLITE_BUSY'))
        .mockResolvedValueOnce(chunk('c') as never)
        .mockRejectedValueOnce(new Error('SQLITE_BUSY'))
        .mockResolvedValueOnce([] as never);
      const find = vi.spyOn(prisma.jobOffer, 'findMany').mockResolvedValue([] as never);
      const reconcile = vi.spyOn(store, 'reconcileGroup').mockResolvedValue();

      expect(await store.repairUnpublishedRoots(undefined, 2)).toEqual({
        repaired: 0,
        failed: 0,
        stoppedEarly: false,
      });
      expect(groupBy).toHaveBeenCalledTimes(8);
      expect(groupBy.mock.calls[0]?.[0]).toEqual(groupBy.mock.calls[1]?.[0]);
      expect(groupBy.mock.calls[6]?.[0]).toMatchObject({ where: { fingerprint: { gt: 'c-1' } } });
      expect(find).toHaveBeenCalledTimes(3);
      expect(reconcile).not.toHaveBeenCalled();
      expect(delay).toHaveBeenCalledTimes(4);
    });

    it('retries a live-group query in place without skipping its chunk', async () => {
      vi.mocked(delay).mockResolvedValue(undefined);
      const groups = [{ fingerprint: 'a' }, { fingerprint: 'b' }];
      const prisma = moduleRef.get(PrismaService);
      vi.spyOn(prisma.jobOffer, 'groupBy').mockResolvedValueOnce(groups as never);
      const find = vi
        .spyOn(prisma.jobOffer, 'findMany')
        .mockRejectedValueOnce({ code: 'P2028' })
        .mockResolvedValueOnce(groups as never);
      const reconcile = vi.spyOn(store, 'reconcileGroup').mockResolvedValue();

      expect(await store.repairUnpublishedRoots()).toEqual({
        repaired: 2,
        failed: 0,
        stoppedEarly: false,
      });
      expect(find).toHaveBeenCalledTimes(2);
      expect(find.mock.calls[0]?.[0]).toEqual(find.mock.calls[1]?.[0]);
      expect(reconcile.mock.calls.map(([fingerprint]) => fingerprint)).toEqual(['a', 'b']);
    });

    it.each(['groupBy', 'findMany'] as const)(
      'stops the pass when %s still fails after six attempts',
      async (method) => {
        vi.mocked(delay).mockResolvedValue(undefined);
        const prisma = moduleRef.get(PrismaService);
        vi.spyOn(prisma.jobOffer, 'groupBy').mockResolvedValue([{ fingerprint: 'a' }] as never);
        const query = vi
          .spyOn(prisma.jobOffer, method)
          .mockRejectedValue(new Error('database is locked'));
        const reconcile = vi.spyOn(store, 'reconcileGroup').mockResolvedValue();
        const warn = vi.spyOn(Logger.prototype, 'warn');

        expect(await store.repairUnpublishedRoots()).toEqual({
          repaired: 0,
          failed: 0,
          stoppedEarly: true,
        });
        expect(query).toHaveBeenCalledTimes(6);
        expect(delay).toHaveBeenCalledTimes(5);
        expect(reconcile).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('database is locked'));
      },
    );

    it.each([
      ['fatal', 'groupBy', { extendedCode: 13 }],
      ['fatal', 'findMany', { code: 'P2028', cause: { originalCode: 'SQLITE_IOERR' } }],
      ['other', 'groupBy', new Error('bad query')],
      ['other', 'findMany', new Error('bad query')],
    ] as const)('stops the pass without retry on a %s %s error', async (_kind, method, error) => {
      const prisma = moduleRef.get(PrismaService);
      vi.spyOn(prisma.jobOffer, 'groupBy').mockResolvedValue([{ fingerprint: 'a' }] as never);
      const query = vi.spyOn(prisma.jobOffer, method).mockRejectedValue(error);
      const reconcile = vi.spyOn(store, 'reconcileGroup').mockResolvedValue();

      expect(await store.repairUnpublishedRoots()).toEqual({
        repaired: 0,
        failed: 0,
        stoppedEarly: true,
      });
      expect(query).toHaveBeenCalledTimes(1);
      expect(delay).not.toHaveBeenCalled();
      expect(reconcile).not.toHaveBeenCalled();
    });

    it('keeps partial counts when a later chunk read fails', async () => {
      const page = [{ fingerprint: 'a' }, { fingerprint: 'b' }];
      const prisma = moduleRef.get(PrismaService);
      vi.spyOn(prisma.jobOffer, 'groupBy')
        .mockResolvedValueOnce(page as never)
        .mockRejectedValueOnce(new Error('bad query'));
      vi.spyOn(prisma.jobOffer, 'findMany').mockResolvedValueOnce(page as never);
      vi.spyOn(store, 'reconcileGroup').mockResolvedValue();

      expect(await store.repairUnpublishedRoots(undefined, 2)).toEqual({
        repaired: 2,
        failed: 0,
        stoppedEarly: true,
      });
    });

    it.each([
      ['retryable', new Error('SQLITE_BUSY')],
      ['retryable', { code: 'P2034' }],
      ['fatal', { code: 'P2028', cause: { originalCode: 'SQLITE_FULL' } }],
      ['fatal', { extendedCode: 10 }],
    ])('stops the pass when a group repair fails with a %s error', async (_kind, error) => {
      const groups = [{ fingerprint: 'a' }, { fingerprint: 'b' }];
      const prisma = moduleRef.get(PrismaService);
      vi.spyOn(prisma.jobOffer, 'groupBy').mockResolvedValueOnce(groups as never);
      vi.spyOn(prisma.jobOffer, 'findMany').mockResolvedValueOnce(groups as never);
      const reconcile = vi.spyOn(store, 'reconcileGroup').mockRejectedValue(error);

      expect(await store.repairUnpublishedRoots()).toEqual({
        repaired: 0,
        failed: 1,
        stoppedEarly: true,
      });
      expect(reconcile).toHaveBeenCalledTimes(1);
    });

    it('counts a failed group repair and continues with the next group on an unclassified error', async () => {
      const groups = Array.from({ length: 4 }, (_, i) => ({ fingerprint: String(i) }));
      const prisma = moduleRef.get(PrismaService);
      vi.spyOn(prisma.jobOffer, 'groupBy').mockResolvedValueOnce(groups as never);
      vi.spyOn(prisma.jobOffer, 'findMany').mockResolvedValueOnce(groups as never);
      const reconcile = vi
        .spyOn(store, 'reconcileGroup')
        .mockRejectedValueOnce(new Error('bad data'))
        .mockRejectedValueOnce(new Error('unexpected shape'))
        .mockResolvedValue();
      const warn = vi.spyOn(Logger.prototype, 'warn');

      expect(await store.repairUnpublishedRoots()).toEqual({
        repaired: 2,
        failed: 2,
        stoppedEarly: false,
      });
      expect(reconcile).toHaveBeenCalledTimes(4);
      expect(warn).toHaveBeenCalledTimes(2);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('Could not repair duplicate group 0'),
      );
    });

    it('returns promptly when aborted during a read retry wait', async () => {
      const prisma = moduleRef.get(PrismaService);
      const controller = new AbortController();
      const query = vi
        .spyOn(prisma.jobOffer, 'groupBy')
        .mockRejectedValue(new Error('SQLITE_BUSY'));
      vi.mocked(delay).mockImplementationOnce(() => {
        controller.abort();
        return Promise.reject(
          Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }),
        );
      });

      expect(await store.repairUnpublishedRoots(controller.signal)).toEqual({
        repaired: 0,
        failed: 0,
        stoppedEarly: true,
      });
      expect(query).toHaveBeenCalledTimes(1);
      expect(delay).toHaveBeenCalledTimes(1);
    });

    it('stops with a real retry wait when the signal aborts', async () => {
      const prisma = moduleRef.get(PrismaService);
      const controller = new AbortController();
      const query = vi
        .spyOn(prisma.jobOffer, 'groupBy')
        .mockRejectedValue(new Error('SQLITE_BUSY'));
      const repair = store.repairUnpublishedRoots(controller.signal);
      setImmediate(() => {
        controller.abort();
      });
      expect(await repair).toEqual({ repaired: 0, failed: 0, stoppedEarly: true });
      expect(query).toHaveBeenCalledTimes(1);
    });

    it('returns before querying when the signal is already aborted', async () => {
      const prisma = moduleRef.get(PrismaService);
      const controller = new AbortController();
      controller.abort();
      const query = vi.spyOn(prisma.jobOffer, 'groupBy');
      expect(await store.repairUnpublishedRoots(controller.signal)).toEqual({
        repaired: 0,
        failed: 0,
        stoppedEarly: true,
      });
      expect(query).not.toHaveBeenCalled();
    });

    it.each([
      ['SQLITE_READONLY_RECOVERY code', { code: 'SQLITE_READONLY_RECOVERY' }],
      ['extended code 264', { extendedCode: 264 }],
      ['extended code 517', { extendedCode: 517 }],
      [
        'P2039 READONLY_RECOVERY',
        {
          code: 'P2039',
          message: 'Database error. Code: `SQLITE_READONLY_RECOVERY`.',
          meta: {
            driverAdapterError: {
              cause: {
                kind: 'sqlite',
                originalCode: 'SQLITE_READONLY_RECOVERY',
                originalMessage: 'attempt to write a readonly database',
                extendedCode: 1,
              },
            },
          },
        },
      ],
      [
        'adapter READONLY_RECOVERY record',
        {
          cause: {
            kind: 'sqlite',
            originalCode: 'SQLITE_READONLY_RECOVERY',
            originalMessage: 'attempt to write a readonly database',
            message: 'attempt to write a readonly database',
            extendedCode: 264,
          },
        },
      ],
      [
        'adapter 264 record',
        {
          cause: {
            kind: 'sqlite',
            extendedCode: 264,
            message: 'attempt to write a readonly database',
          },
        },
      ],
    ])('retries a repair read after a transient %s', async (_label, error) => {
      vi.mocked(delay).mockResolvedValue(undefined);
      const prisma = moduleRef.get(PrismaService);
      const query = vi
        .spyOn(prisma.jobOffer, 'groupBy')
        .mockRejectedValueOnce(error)
        .mockResolvedValueOnce([] as never);
      expect(await store.repairUnpublishedRoots()).toMatchObject({ stoppedEarly: false });
      expect(query).toHaveBeenCalledTimes(2);
    });

    it.each([
      { code: 'P2039', originalCode: 'SQLITE_IOERR_LOCK', message: 'disk I/O error' },
      { code: 'P2039', originalCode: 'SQLITE_IOERR_READ', message: 'disk I/O error' },
      {
        kind: 'sqlite',
        originalCode: 'SQLITE_IOERR_READ',
        message: 'disk I/O error',
        extendedCode: 266,
      },
      { extendedCode: 266 },
      { extendedCode: 13 },
      { extendedCode: 14 },
      { extendedCode: 8 },
      { extendedCode: 520 },
      { extendedCode: 5130 },
      { extendedCode: 3850 },
      { code: 'SQLITE_IOERR_LOCKX' },
      { code: 'SQLITE_IOERR_LOCK' },
      { code: 'SQLITE_READONLY_RECOVERY', message: 'database or disk is full' },
      { code: 'SQLITE_READONLY_CANTLOCK' },
      { code: 'SQLITE_IOERR_SHMLOCK' },
      { extendedCode: 5, message: 'database or disk is full' },
      { code: 'SQLITE_IOERR_LOCK', message: 'SQLITE_FULL disk full' },
      { code: 'SQLITE_IOERR_LOCK', cause: { extendedCode: 13 } },
      { message: 'SQLITE_READONLY_RECOVERY SQLITE_FULL' },
      ...['FULL', 'IOERR', 'READONLY', 'CORRUPT', 'CANTOPEN', 'NOTADB'].map((name) => ({
        code: 'P2028',
        cause: { originalCode: `SQLITE_${name}` },
      })),
    ])('does not retry a repair read after fatal %o', async (error) => {
      const prisma = moduleRef.get(PrismaService);
      const query = vi.spyOn(prisma.jobOffer, 'groupBy').mockRejectedValue(error);
      expect(await store.repairUnpublishedRoots()).toMatchObject({ stoppedEarly: true });
      expect(query).toHaveBeenCalledTimes(1);
    });

    it('counts and logs a failure even when the reconcile aborts the signal', async () => {
      const root = await store.upsert(fakeJob('getonbrd', { externalId: 'root' }), T1);
      await store.upsert(fakeJob('linkedin', { externalId: 'live' }), T2);
      await database.prisma.jobOffer.update({
        where: { id: root.jobOffer.id },
        data: { unpublishedAt: T3 },
      });
      const controller = new AbortController();
      const reconcile = vi.spyOn(store, 'reconcileGroup').mockImplementation(() => {
        controller.abort();
        return Promise.reject(new Error('busy'));
      });
      const warn = vi.spyOn(Logger.prototype, 'warn');
      expect(await store.repairUnpublishedRoots(controller.signal)).toEqual({
        repaired: 0,
        failed: 1,
        stoppedEarly: true,
      });
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(String(root.jobOffer.fingerprint)));
      reconcile.mockRestore();
    });

    it('stops repairing between fingerprint groups when aborted', async () => {
      for (const title of ['First title', 'Second title']) {
        const root = await store.upsert(fakeJob('getonbrd', { externalId: title, title }), T1);
        await store.upsert(fakeJob('linkedin', { externalId: title, title }), T2);
        await database.prisma.jobOffer.update({
          where: { id: root.jobOffer.id },
          data: { unpublishedAt: T3 },
        });
      }
      const controller = new AbortController();
      const reconcile = store.reconcileGroup.bind(store);
      const spy = vi.spyOn(store, 'reconcileGroup').mockImplementation(async (fingerprint, tx) => {
        await reconcile(fingerprint, tx);
        controller.abort();
      });
      expect(await store.repairUnpublishedRoots(controller.signal)).toEqual({
        repaired: 1,
        failed: 0,
        stoppedEarly: true,
      });
      expect(spy).toHaveBeenCalledTimes(1);
      spy.mockRestore();
      expect(await store.repairUnpublishedRoots()).toEqual({
        repaired: 1,
        failed: 0,
        stoppedEarly: false,
      });
    });

    it.each([
      ['P1008', () => knownError('P1008')],
      ['P2002', () => knownError('P2002')],
      ['P2028', () => knownError('P2028')],
      ['P2034', () => knownError('P2034')],
      ['SQLITE_BUSY code', () => ({ code: 'SQLITE_BUSY' })],
      ['SQLITE_BUSY_SNAPSHOT code', () => ({ code: 'SQLITE_BUSY_SNAPSHOT' })],
      ['SQLITE_LOCKED code', () => ({ code: 'SQLITE_LOCKED' })],
      ['SQLITE_LOCKED_SHAREDCACHE code', () => ({ code: 'SQLITE_LOCKED_SHAREDCACHE' })],
      ['SQLITE_BUSY message', () => new Error('SQLITE_BUSY: database busy')],
      ['SQLITE_LOCKED message', () => new Error('SQLITE_LOCKED')],
      ['database is locked', () => new Error('database is locked')],
      ['database table is locked', () => new Error('database table is locked')],
      ['busy cause', () => new Error('wrapped', { cause: { code: 'SQLITE_BUSY' } })],
      [
        'READONLY_RECOVERY code',
        () => ({
          meta: { driverAdapterError: { cause: { originalCode: 'SQLITE_READONLY_RECOVERY' } } },
        }),
      ],
      [
        'extended code 264',
        () => ({ meta: { driverAdapterError: { cause: { extendedCode: 264 } } } }),
      ],
    ])('retries a transaction after %s', async (_label, makeError) => {
      const prisma = moduleRef.get(PrismaService);
      const transaction = vi.spyOn(prisma, '$transaction').mockRejectedValueOnce(makeError());
      vi.mocked(delay).mockResolvedValue(undefined);
      await expect(store.reconcileGroup('missing')).resolves.toBeUndefined();
      expect(transaction).toHaveBeenCalledTimes(2);
      expect(delay).toHaveBeenCalledTimes(1);
    });

    it.each([
      [
        'a fatal code in the cause chain',
        () => knownError('P2034', { originalCode: 'SQLITE_FULL' }),
      ],
      ['an unclassified error', () => new Error('bad data')],
    ])('does not retry a transaction after %s', async (_label, makeError) => {
      const prisma = moduleRef.get(PrismaService);
      const error = makeError();
      const transaction = vi.spyOn(prisma, '$transaction').mockRejectedValue(error);
      await expect(store.reconcileGroup('missing')).rejects.toBe(error);
      expect(transaction).toHaveBeenCalledTimes(1);
      expect(delay).not.toHaveBeenCalled();
    });

    it('excludes an unpublished same-source row from canonical offers', async () => {
      const gone = await store.insertUnpublished(fakeJob('getonbrd', { externalId: 'a1' }), T1);
      const live = await store.upsert(fakeJob('getonbrd', { externalId: 'a2' }), T2);
      const other = await store.upsert(fakeJob('linkedin', { externalId: 'l' }), T3);
      const canonicalOffers = await database.prisma.jobOffer.findMany({
        where: { fingerprint: live.jobOffer.fingerprint, duplicateOfId: null, unpublishedAt: null },
      });
      expect(gone.jobOffer.duplicateOfId).toBeNull();
      expect(other.jobOffer.duplicateOfId).toBe(live.jobOffer.id);
      expect(canonicalOffers.map((row) => row.id)).toEqual([live.jobOffer.id]);
    });

    it('restores the earliest root when an unpublished posting is seen again', async () => {
      const job = fakeJob('getonbrd', { externalId: 'root' });
      const root = await store.insertUnpublished(job, T1);
      const other = await store.upsert(fakeJob('linkedin', { externalId: 'other' }), T2);

      const restored = await store.upsert(job, T3);
      expect(restored.jobOffer.unpublishedAt).toBeNull();
      expect(restored.jobOffer.duplicateOfId).toBeNull();
      const refreshedOther = await database.prisma.jobOffer.findUniqueOrThrow({
        where: { id: other.jobOffer.id },
      });
      expect(refreshedOther.duplicateOfId).toBe(root.jobOffer.id);
    });

    it('keeps the earliest posting as root when every member is unpublished', async () => {
      const first = await store.insertUnpublished(fakeJob('getonbrd', { externalId: 'a' }), T1);
      const second = await store.insertUnpublished(fakeJob('linkedin', { externalId: 'b' }), T2);

      expect(second.jobOffer.duplicateOfId).toBe(first.jobOffer.id);
      const refreshedFirst = await database.prisma.jobOffer.findUniqueOrThrow({
        where: { id: first.jobOffer.id },
      });
      expect(refreshedFirst.duplicateOfId).toBeNull();
    });

    it('relinks same-source members when insertUnpublished changes the root', async () => {
      const first = await store.upsert(fakeJob('getonbrd', { externalId: 'a' }), T1);
      const second = await store.upsert(fakeJob('linkedin', { externalId: 'b' }), T2);
      const third = await store.upsert(fakeJob('linkedin', { externalId: 'c' }), T3);
      const fourth = await store.upsert(fakeJob('getonbrd', { externalId: 'd' }), T4);

      const gone = await store.insertUnpublished(fakeJob('getonbrd', { externalId: 'a' }), T4);
      expect(gone.jobOffer.duplicateOfId).toBe(second.jobOffer.id);
      const rows = await database.prisma.jobOffer.findMany({ orderBy: { firstSeenAt: 'asc' } });
      expect(rows.map((row) => row.id)).toEqual([
        first.jobOffer.id,
        second.jobOffer.id,
        third.jobOffer.id,
        fourth.jobOffer.id,
      ]);
      expect(rows.map((row) => row.duplicateOfId)).toEqual([
        second.jobOffer.id,
        null,
        null,
        second.jobOffer.id,
      ]);
    });

    it('never links two jobs from the same source even with the same fingerprint', async () => {
      const getonbrd1 = await store.upsert(fakeJob('getonbrd', { externalId: 'slug-a' }), T1);
      const getonbrd2 = await store.upsert(fakeJob('getonbrd', { externalId: 'slug-b' }), T2);
      const linkedin1 = await store.upsert(fakeJob('linkedin', { externalId: 'li-1' }), T3);
      const getonbrd3 = await store.upsert(fakeJob('getonbrd', { externalId: 'slug-c' }), T4);

      expect(getonbrd1.jobOffer.duplicateOfId).toBeNull();
      expect(getonbrd2.jobOffer.duplicateOfId).toBeNull();
      expect(linkedin1.jobOffer.duplicateOfId).toBe(getonbrd1.jobOffer.id);
      // Even after another source exists in the group, a new same-source job stays unlinked.
      expect(getonbrd3.jobOffer.duplicateOfId).toBeNull();
    });

    it('promotes an out-of-order earlier-seen cross-source job to canonical and re-points later rows', async () => {
      const laterLinkedin = await store.upsert(fakeJob('linkedin', { externalId: 'li-1' }), T2);
      expect(laterLinkedin.jobOffer.duplicateOfId).toBeNull();

      const earlierGetonbrd = await store.upsert(fakeJob('getonbrd', { externalId: 'gob-1' }), T1);
      expect(earlierGetonbrd.jobOffer.duplicateOfId).toBeNull();

      const refreshedLinkedin = await database.prisma.jobOffer.findUniqueOrThrow({
        where: { id: laterLinkedin.jobOffer.id },
      });
      expect(refreshedLinkedin.duplicateOfId).toBe(earlierGetonbrd.jobOffer.id);
    });

    it('reconciles links when an updated posting changes its fingerprint', async () => {
      const canonical = await store.upsert(fakeJob('getonbrd', { externalId: 'gob-1' }), T1);
      const second = await store.upsert(fakeJob('linkedin', { externalId: 'li-1' }), T2);
      const third = await store.upsert(fakeJob('indeed', { externalId: 'in-1' }), T3);

      expect(second.jobOffer.duplicateOfId).toBe(canonical.jobOffer.id);
      expect(third.jobOffer.duplicateOfId).toBe(canonical.jobOffer.id);

      // Update the canonical row so its fingerprint changes; remaining peers should re-home to `second`.
      const moved: FullJob = fakeJob('getonbrd', {
        externalId: 'gob-1',
        title: 'Staff Platform Engineer',
      });
      const updatedCanonical = await store.upsert(moved, T4);
      expect(updatedCanonical.jobOffer.duplicateOfId).toBeNull();

      const refreshedSecond = await database.prisma.jobOffer.findUniqueOrThrow({
        where: { id: second.jobOffer.id },
      });
      const refreshedThird = await database.prisma.jobOffer.findUniqueOrThrow({
        where: { id: third.jobOffer.id },
      });

      expect(refreshedSecond.duplicateOfId).toBeNull();
      expect(refreshedThird.duplicateOfId).toBe(second.jobOffer.id);
    });

    it('sets duplicateOfId to null via ON DELETE SET NULL and repairs surviving links on later insert or reconcileGroup', async () => {
      const first = await store.upsert(fakeJob('getonbrd', { externalId: 'gob-1' }), T1);
      const second = await store.upsert(fakeJob('linkedin', { externalId: 'li-1' }), T2);
      const third = await store.upsert(fakeJob('indeed', { externalId: 'in-1' }), T3);
      expect(second.jobOffer.duplicateOfId).toBe(first.jobOffer.id);
      expect(third.jobOffer.duplicateOfId).toBe(first.jobOffer.id);

      await database.prisma.jobOffer.delete({ where: { id: first.jobOffer.id } });

      // ON DELETE SET NULL clears the deleted canonical reference without deleting survivors.
      const unlinkedSecond = await database.prisma.jobOffer.findUniqueOrThrow({
        where: { id: second.jobOffer.id },
      });
      const unlinkedThird = await database.prisma.jobOffer.findUniqueOrThrow({
        where: { id: third.jobOffer.id },
      });
      expect(unlinkedSecond.duplicateOfId).toBeNull();
      expect(unlinkedThird.duplicateOfId).toBeNull();

      // A later insert into the same fingerprint group repairs links for all surviving rows.
      const fourth = await store.upsert(fakeJob('workana', { externalId: 'wk-1' }), T4);
      const repairedSecond = await database.prisma.jobOffer.findUniqueOrThrow({
        where: { id: second.jobOffer.id },
      });
      const repairedThird = await database.prisma.jobOffer.findUniqueOrThrow({
        where: { id: third.jobOffer.id },
      });

      expect(repairedSecond.duplicateOfId).toBeNull();
      expect(repairedThird.duplicateOfId).toBe(second.jobOffer.id);
      expect(fourth.jobOffer.duplicateOfId).toBe(second.jobOffer.id);

      // Explicit `reconcileGroup()` also repairs links immediately after a hard delete.
      await database.prisma.jobOffer.delete({ where: { id: second.jobOffer.id } });
      expect(third.jobOffer.fingerprint).not.toBeNull();
      if (third.jobOffer.fingerprint !== null) {
        await store.reconcileGroup(third.jobOffer.fingerprint);
      }

      const newCanonicalThird = await database.prisma.jobOffer.findUniqueOrThrow({
        where: { id: third.jobOffer.id },
      });
      const rehomedFourth = await database.prisma.jobOffer.findUniqueOrThrow({
        where: { id: fourth.jobOffer.id },
      });
      expect(newCanonicalThird.duplicateOfId).toBeNull();
      expect(rehomedFourth.duplicateOfId).toBe(third.jobOffer.id);
    });

    it('reconciles both the old and new fingerprint groups when a job moves between groups', async () => {
      // Group A: gob-a (T1, canonical) <- li-a (T2) <- in-a (T3)
      const gobA = await store.upsert(
        fakeJob('getonbrd', { externalId: 'gob-a', title: 'Frontend Developer' }),
        T1,
      );
      const liA = await store.upsert(
        fakeJob('linkedin', { externalId: 'li-a', title: 'Frontend Developer' }),
        T2,
      );
      const inA = await store.upsert(
        fakeJob('indeed', { externalId: 'in-a', title: 'Frontend Developer' }),
        T3,
      );

      // Group B: gob-b (T2) and an unlinked li-b (T3) simulating a stale state after deletion.
      const gobB = await store.upsert(
        fakeJob('getonbrd', { externalId: 'gob-b', title: 'Platform Engineer' }),
        T2,
      );
      const liB = await store.upsert(
        fakeJob('linkedin', { externalId: 'li-b', title: 'Platform Engineer' }),
        T3,
      );
      await database.prisma.jobOffer.update({
        where: { id: liB.jobOffer.id },
        data: { duplicateOfId: null },
      });

      // Move li-a (T2) from Group A into Group B (not earliest if gob-b has smaller id, or equal T2).
      // Also move gob-a (T1) into Group B in a second step so both non-earliest and earliest moves are tested.
      await store.upsert(
        fakeJob('linkedin', { externalId: 'li-a', title: 'Platform Engineer' }),
        T4,
      );

      // Group A remains consistent (in-a still points to gob-a).
      const refreshedInA = await database.prisma.jobOffer.findUniqueOrThrow({
        where: { id: inA.jobOffer.id },
      });
      expect(refreshedInA.duplicateOfId).toBe(gobA.jobOffer.id);

      // Group B is fully reconciled (including previously stale li-b) with no chains or self-links.
      const groupB = await database.prisma.jobOffer.findMany({
        where: { fingerprint: gobB.jobOffer.fingerprint },
        orderBy: [{ firstSeenAt: 'asc' }, { id: 'asc' }],
      });
      expect(groupB).toHaveLength(3);
      const canonicalB = groupB[0];
      expect(canonicalB).toBeDefined();
      if (canonicalB !== undefined) {
        expect(canonicalB.duplicateOfId).toBeNull();
        for (const member of groupB.slice(1)) {
          expect(member.duplicateOfId).not.toBe(member.id);
          expect(member.duplicateOfId).toBe(
            member.source === canonicalB.source ? null : canonicalB.id,
          );
        }
      }

      // Now move gob-a (T1) out of Group A and verify li-a/in-a in Group A stay valid (in-a becomes sole root).
      await store.upsert(
        fakeJob('getonbrd', { externalId: 'gob-a', title: 'Security Architect' }),
        T4,
      );
      const finalInA = await database.prisma.jobOffer.findUniqueOrThrow({
        where: { id: inA.jobOffer.id },
      });
      expect(finalInA.duplicateOfId).toBeNull();
      expect(liA.jobOffer.id).not.toBe(finalInA.id);
    });

    it('clears duplicateOfId when a duplicate posting updates to a non-matching fingerprint', async () => {
      const canonical = await store.upsert(fakeJob('getonbrd', { externalId: 'gob-1' }), T1);
      const duplicate = await store.upsert(fakeJob('linkedin', { externalId: 'li-1' }), T2);
      expect(duplicate.jobOffer.duplicateOfId).toBe(canonical.jobOffer.id);

      const updated = await store.upsert(
        fakeJob('linkedin', { externalId: 'li-1', title: 'Principal Security Engineer' }),
        T3,
      );

      expect(updated.jobOffer.duplicateOfId).toBeNull();
    });

    it('stores fingerprint as null and skips cross-source linking when normalized company is empty', async () => {
      const first = await store.upsert(
        fakeJob('getonbrd', { externalId: 'gob-empty-co', company: { name: '---', url: null } }),
        T1,
      );
      const second = await store.upsert(
        fakeJob('linkedin', { externalId: 'li-empty-co', company: { name: '...', url: null } }),
        T2,
      );

      expect(first.jobOffer.fingerprint).toBeNull();
      expect(first.jobOffer.duplicateOfId).toBeNull();
      expect(second.jobOffer.fingerprint).toBeNull();
      expect(second.jobOffer.duplicateOfId).toBeNull();
    });

    it('flattens pre-existing duplicateOfId chains so chains never form and no job links to itself', async () => {
      const first = await store.upsert(fakeJob('getonbrd', { externalId: 'gob-root' }), T1);
      const second = await store.upsert(fakeJob('linkedin', { externalId: 'li-mid' }), T2);
      // Inject a broken chain pointing third -> second instead of third -> first.
      const third = await database.prisma.jobOffer.create({
        data: {
          source: 'indeed',
          externalId: 'in-chained',
          url: 'https://indeed.example/jobs/in-chained',
          title: first.jobOffer.title,
          company: first.jobOffer.company,
          fingerprint: first.jobOffer.fingerprint,
          duplicateOfId: second.jobOffer.id,
          firstSeenAt: T3,
          lastSeenAt: T3,
        },
      });

      const fourth = await store.upsert(fakeJob('workana', { externalId: 'wk-1' }), T4);

      const all = await database.prisma.jobOffer.findMany({
        where: { fingerprint: first.jobOffer.fingerprint },
      });
      for (const row of all) {
        expect(row.duplicateOfId).not.toBe(row.id);
      }
      const repairedThird = await database.prisma.jobOffer.findUniqueOrThrow({
        where: { id: third.id },
      });
      expect(repairedThird.duplicateOfId).toBe(first.jobOffer.id);
      expect(fourth.jobOffer.duplicateOfId).toBe(first.jobOffer.id);
    });

    it('handles concurrent upserts of the same job and of cross-source duplicates safely', async () => {
      const sameJob = fakeJob('getonbrd', {
        externalId: 'concurrent-same',
        title: 'Senior Frontend Developer',
        company: { name: 'Acme Digital SpA', url: null },
        locations: [{ city: 'Santiago', region: null, country: 'Chile' }],
      });

      // Open a second Nest/Prisma connection to the same SQLite file to exercise real lock/unique races.
      const secondModule = await Test.createTestingModule({
        imports: [testConfigModule({ DATABASE_URL: database.url }), DatabaseModule],
        providers: [JobOfferStore],
      }).compile();
      await secondModule.init();
      const secondStore = secondModule.get(JobOfferStore);

      try {
        // Concurrent upserts of the exact same `(source, externalId)` across both stores and within one store.
        const sameResults = await Promise.all([
          store.upsert(sameJob, T1),
          secondStore.upsert(sameJob, T2),
          store.upsert(sameJob, T3),
        ]);

        const uniqueIds = new Set(sameResults.map((result) => result.jobOffer.id));
        expect(uniqueIds.size).toBe(1);
        expect(await database.prisma.jobOffer.count()).toBe(1);

        // Concurrent inserts of two cross-source duplicates across separate connections.
        const gobDup = fakeJob('getonbrd', {
          externalId: 'gob-concurrent-dup',
          title: 'Backend Engineer',
          company: { name: 'Northwind Ltda.', url: null },
          locations: [{ city: 'Santiago', region: null, country: 'Chile' }],
        });
        const liDup = fakeJob('linkedin', {
          externalId: 'li-concurrent-dup',
          title: 'Backend Engineer (Remote)',
          company: { name: 'Northwind', url: null },
          locationRaw: 'Santiago, Santiago Metropolitan Region, Chile',
          locations: [
            { city: 'Santiago', region: 'Santiago Metropolitan Region', country: 'Chile' },
          ],
          workMode: null,
        });

        await Promise.all([store.upsert(gobDup, T1), secondStore.upsert(liDup, T2)]);

        const storedGob = await database.prisma.jobOffer.findUniqueOrThrow({
          where: { source_externalId: { source: 'getonbrd', externalId: 'gob-concurrent-dup' } },
        });
        const storedLi = await database.prisma.jobOffer.findUniqueOrThrow({
          where: { source_externalId: { source: 'linkedin', externalId: 'li-concurrent-dup' } },
        });

        expect(storedGob.fingerprint).toBe(storedLi.fingerprint);
        expect(storedGob.duplicateOfId).toBeNull();
        expect(storedLi.duplicateOfId).toBe(storedGob.id);
      } finally {
        await secondModule.close();
      }
    });

    it('creates no duplicate rows when the same provider scrape is run twice', async () => {
      const provider = new FakeJobProvider({
        source: 'getonbrd',
        jobs: [
          fakeJob('getonbrd', { externalId: 'job-1', title: 'Frontend Developer' }),
          fakeJob('getonbrd', { externalId: 'job-2', title: 'Backend Developer' }),
        ],
      });
      const query: SearchQuery = {
        keywords: ['developer'],
        location: null,
        workModes: [],
        postedWithinDays: null,
      };

      const run1Statuses: string[] = [];
      await consumeSearch(provider.search(query, searchContext()), async (job) => {
        const res = await store.upsert(job, T1);
        run1Statuses.push(res.status);
      });

      const run2Statuses: string[] = [];
      await consumeSearch(provider.search(query, searchContext()), async (job) => {
        const res = await store.upsert(job, T2);
        run2Statuses.push(res.status);
      });

      expect(run1Statuses).toEqual(['inserted', 'inserted']);
      expect(run2Statuses).toEqual(['updated', 'updated']);
      expect(await database.prisma.jobOffer.count()).toBe(2);
      expect(await database.prisma.jobOfferLocation.count()).toBe(2);
    });
  });
});
