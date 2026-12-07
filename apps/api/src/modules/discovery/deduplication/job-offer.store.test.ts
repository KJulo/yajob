import { Test, type TestingModule } from '@nestjs/testing';
import { type FullJob, jobSource, type NormalizedJob, type SearchQuery } from '@yajob/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createTestDatabase, type TestDatabase } from '../../../../test/database.js';
import {
  fakeJob,
  FakeJobProvider,
  fakeListing,
  searchContext,
  testConfigModule,
} from '../../../../test/fake-job-provider.js';
import { DatabaseModule } from '../../../database/index.js';
import { DiscoveryModule } from '../discovery.module.js';
import { consumeSearch } from '../providers/consume-search.js';
import { computeJobFingerprint } from './fingerprint.js';
import { JobOfferStore } from './job-offer.store.js';

const T1 = new Date('2026-12-01T10:00:00.000Z');
const T2 = new Date('2026-12-01T12:00:00.000Z');
const T3 = new Date('2026-12-01T14:00:00.000Z');
const T4 = new Date('2026-12-01T16:00:00.000Z');

describe('JobOfferStore', () => {
  let database: TestDatabase;
  let moduleRef: TestingModule;
  let store: JobOfferStore;

  beforeEach(async () => {
    database = await createTestDatabase();
    moduleRef = await Test.createTestingModule({
      imports: [testConfigModule({ DATABASE_URL: database.url }), DatabaseModule, DiscoveryModule],
    }).compile();
    await moduleRef.init();
    store = moduleRef.get(JobOfferStore);
  });

  afterEach(async () => {
    await moduleRef.close();
    await database.cleanup();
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

    it('sets duplicateOfId to null via ON DELETE SET NULL when the canonical row is deleted', async () => {
      const canonical = await store.upsert(fakeJob('getonbrd', { externalId: 'gob-1' }), T1);
      const duplicate = await store.upsert(fakeJob('linkedin', { externalId: 'li-1' }), T2);
      expect(duplicate.jobOffer.duplicateOfId).toBe(canonical.jobOffer.id);

      await database.prisma.jobOffer.delete({ where: { id: canonical.jobOffer.id } });

      const remaining = await database.prisma.jobOffer.findUniqueOrThrow({
        where: { id: duplicate.jobOffer.id },
      });
      expect(remaining.duplicateOfId).toBeNull();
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

    it('resolves pre-existing duplicateOfId pointers to the canonical root so chains never form', async () => {
      const root = await store.upsert(fakeJob('getonbrd', { externalId: 'gob-root' }), T2);
      // Simulate an anomalous pre-existing row pointing to `root` with an earlier `firstSeenAt`.
      await database.prisma.jobOffer.create({
        data: {
          source: 'linkedin',
          externalId: 'li-chained',
          url: 'https://linkedin.example/jobs/li-chained',
          title: root.jobOffer.title,
          company: root.jobOffer.company,
          fingerprint: root.jobOffer.fingerprint,
          duplicateOfId: root.jobOffer.id,
          firstSeenAt: T1,
          lastSeenAt: T1,
        },
      });

      const third = await store.upsert(fakeJob('indeed', { externalId: 'in-1' }), T3);

      expect(third.jobOffer.duplicateOfId).toBe(root.jobOffer.id);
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
