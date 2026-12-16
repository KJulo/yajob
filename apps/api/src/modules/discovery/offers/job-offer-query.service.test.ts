import { Test, type TestingModule } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestDatabase, type TestDatabase } from '../../../../test/database.js';
import { testConfigModule } from '../../../../test/fake-job-provider.js';
import {
  DatabaseBusyError,
  DatabaseModule,
  Prisma,
  PrismaService,
} from '../../../database/index.js';
import {
  CANONICAL_URL_NO_KEY,
  CANONICAL_URL_VERSION,
  canonicalJobUrlKey,
} from '../../../http/index.js';
import { JobOfferStore } from '../deduplication/job-offer.store.js';
import { JobOfferQueryService } from './job-offer-query.service.js';

const T1 = new Date('2026-12-01T10:00:00.000Z');
const T2 = new Date('2026-12-05T10:00:00.000Z');
const T3 = new Date('2026-12-10T10:00:00.000Z');
const T4 = new Date('2026-12-12T10:00:00.000Z');
const T5 = new Date('2026-12-13T10:00:00.000Z');

function requireKey(url: string): string {
  const key = canonicalJobUrlKey(url);
  if (key === null) throw new Error(`Expected canonical key for ${url}`);
  return key;
}

describe('JobOfferQueryService', () => {
  let database: TestDatabase;
  let moduleRef: TestingModule;
  let service: JobOfferQueryService;

  beforeEach(async () => {
    database = await createTestDatabase();
    moduleRef = await Test.createTestingModule({
      imports: [testConfigModule({ DATABASE_URL: database.url }), DatabaseModule],
      providers: [JobOfferStore, JobOfferQueryService],
    }).compile();
    await moduleRef.init();
    service = moduleRef.get(JobOfferQueryService);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await moduleRef.close();
    await database.cleanup();
  });

  async function seedProfile(name: string) {
    return database.prisma.searchProfile.create({
      data: {
        name,
        includeKeywords: ['TypeScript'],
        excludeKeywords: [],
        workModes: [],
      },
    });
  }

  async function seedOffer(overrides: Partial<Prisma.JobOfferUncheckedCreateInput> = {}) {
    const id = overrides.id ?? `offer-${Math.random().toString(36).slice(2, 10)}`;
    return database.prisma.jobOffer.create({
      data: {
        id,
        source: 'getonbrd',
        externalId: `ext-${id}`,
        url: `https://example.com/jobs/${id}`,
        title: 'Software Engineer',
        company: 'Acme Corp',
        locationRaw: 'Santiago, Chile',
        workMode: 'remote',
        seniority: 'Senior',
        salaryRaw: '$4,000 USD/month',
        salaryMin: 4000,
        salaryMax: 5000,
        salaryCurrency: 'USD',
        salaryPeriod: 'month',
        tags: ['TypeScript', 'React'],
        publishedAt: T1,
        publishedAtPrecision: 'instant',
        firstSeenAt: T1,
        lastSeenAt: T1,
        ...overrides,
      },
    });
  }

  it('looks up multiple indexed keys in a single query', async () => {
    const one = 'https://example.com/jobs/one';
    const two = 'https://example.com/jobs/two';
    const oneKey = requireKey(one);
    const twoKey = requireKey(two);
    await seedOffer({ id: 'one', url: one, canonicalUrl: oneKey });
    await seedOffer({ id: 'two', url: two, canonicalUrl: twoKey });
    const find = vi.spyOn(moduleRef.get(PrismaService).jobOffer, 'findMany');
    const result = await service.findByCanonicalUrls([oneKey, twoKey]);
    expect(result.size).toBe(2);
    expect(find).toHaveBeenCalledOnce();
  });

  it('chooses the same oldest offer by canonical key, including stale rows and ties', async () => {
    const url = 'https://example.com/jobs/shared';
    const key = requireKey(url);
    await seedOffer({ id: 'z', url, canonicalUrl: key, firstSeenAt: T2 });
    await seedOffer({ id: 'b', url: `${url}?utm_source=x`, canonicalUrl: null, firstSeenAt: T1 });
    await seedOffer({ id: 'a', url, canonicalUrl: key, firstSeenAt: T1 });
    const result = await service.findByCanonicalUrls([key]);
    expect(result.get(key)).toEqual(await service.findAllByUrl(url));
    expect(result.get(key)).toMatchObject([{ id: 'a' }, { id: 'b' }, { id: 'z' }]);
  });

  it.each([
    ['https://x.com/jobs/%7Edev', 'https://x.com/jobs/~dev'],
    ['https://x.com/jobs/~dev', 'https://x.com/jobs/%7edev/'],
  ])('finds the stale offer %s for %s by key and by URL', async (stored, wanted) => {
    await seedOffer({ id: 'tilde', url: stored, canonicalUrl: null });
    const key = requireKey('https://x.com/jobs/~dev');
    const byKey = await service.findByCanonicalUrls([key]);
    expect(byKey.get(key)).toMatchObject([{ id: 'tilde' }]);
    expect(await service.findAllByUrl(wanted)).toEqual(byKey.get(key));
  });

  it('finds an unpublished offer by id and returns only snapshot fields', async () => {
    const offer = await seedOffer({ id: 'hidden', unpublishedAt: T3 });
    expect(await service.findById(offer.id)).toEqual({
      id: offer.id,
      url: offer.url,
      title: offer.title,
      company: offer.company,
      source: offer.source,
    });
    expect(await service.findById('missing')).toBeNull();
  });

  it('finds the oldest exact URL match, breaking ties by id, including unpublished offers', async () => {
    const url = 'https://example.com/shared';
    await seedOffer({ id: 'later', url, firstSeenAt: T2 });
    await seedOffer({ id: 'b', url, firstSeenAt: T1 });
    const oldest = await seedOffer({ id: 'a', url, firstSeenAt: T1, unpublishedAt: T3 });
    expect(await service.findByUrl('https://example.com/shared/?utm_source=test#fragment')).toEqual(
      {
        id: oldest.id,
        url: oldest.url,
        title: oldest.title,
        company: oldest.company,
        source: oldest.source,
      },
    );
    expect(await service.findByUrl('https://example.com/other')).toBeNull();
  });

  it('does not fetch offers on a different path of the same origin', async () => {
    await seedOffer({ id: 'target', url: 'https://example.com/jobs/target/?utm_source=test' });
    await seedOffer({ id: 'other', url: 'https://example.com/jobs/other' });
    const delegate = moduleRef.get(PrismaService).jobOffer;
    const original = delegate.findMany.bind(delegate);
    let fetchedIds: string[] = [];
    vi.spyOn(delegate, 'findMany').mockImplementation(((args: Prisma.JobOfferFindManyArgs) =>
      original(args).then((rows) => {
        fetchedIds = rows.map((row) => row.id);
        return rows;
      })) as unknown as typeof delegate.findMany);
    expect(await service.findByUrl('https://example.com/jobs/target#apply')).toMatchObject({
      id: 'target',
    });
    expect(fetchedIds).toEqual(['target']);
  });

  it('finds stale default-port URLs and indexed current keys', async () => {
    await seedOffer({ id: 'port', url: 'https://example.com:443/jobs/port?utm_x=y' });
    await seedOffer({
      id: 'indexed',
      url: 'https://user:pw@example.com/jobs/indexed?utm_x=y',
      canonicalUrl: requireKey('https://example.com/jobs/indexed'),
    });
    expect(await service.findByUrl('https://example.com/jobs/port')).toMatchObject({ id: 'port' });
    expect(await service.findByUrl('https://example.com/jobs/indexed')).toMatchObject({
      id: 'indexed',
    });
  });

  it('performs no write and queries the canonical index directly when no offers are stale', async () => {
    const indexedKey = requireKey('https://example.test/jobs/1');
    await seedOffer({
      id: 'indexed',
      url: 'https://example.test/jobs/1?utm_x=y',
      canonicalUrl: indexedKey,
      updatedAt: T1,
    });
    await seedOffer({
      id: 'non-http',
      url: 'mailto:jobs@example.test',
      canonicalUrl: CANONICAL_URL_NO_KEY,
      updatedAt: T2,
    });
    const prisma = moduleRef.get(PrismaService);
    const transactionSpy = vi.spyOn(prisma, '$transaction');
    const findManySpy = vi.spyOn(prisma.jobOffer, 'findMany');
    expect(await service.findAllByUrl('https://example.test/jobs/1')).toMatchObject([
      { id: 'indexed' },
    ]);
    expect(transactionSpy).not.toHaveBeenCalled();
    expect(findManySpy).toHaveBeenCalledTimes(1);
    expect(findManySpy.mock.calls.map(([args]) => args?.where)).toEqual([
      { canonicalUrl: indexedKey },
    ]);
    const rows = await database.prisma.jobOffer.findMany({ orderBy: { id: 'asc' } });
    expect(rows.map((row) => [row.id, row.updatedAt.getTime()])).toEqual([
      ['indexed', T1.getTime()],
      ['non-http', T2.getTime()],
    ]);
  });

  it('matches non-canonicalizable input by exact URL only', async () => {
    await seedOffer({
      id: 'mail',
      url: 'mailto:jobs@example.test',
      canonicalUrl: CANONICAL_URL_NO_KEY,
    });
    const delegate = moduleRef.get(PrismaService).jobOffer;
    const spy = vi.spyOn(delegate, 'findMany');
    expect(await service.findByUrl('mailto:jobs@example.test')).toMatchObject({ id: 'mail' });
    expect(spy.mock.calls.map(([args]) => args?.where)).toEqual([
      { url: { in: ['mailto:jobs@example.test', 'mailto:jobs@example.test'] } },
    ]);
  });

  it('repairs stale offers before looking them up by canonical key', async () => {
    await seedOffer({
      id: 'legacy',
      url: 'https://user@x.test/jobs/1',
      canonicalUrl: null,
      updatedAt: T1,
    });
    expect(await service.findByUrl('https://user@x.test/jobs/1')).toMatchObject({ id: 'legacy' });
    expect(
      await database.prisma.jobOffer.findUniqueOrThrow({ where: { id: 'legacy' } }),
    ).toMatchObject({
      canonicalUrl: requireKey('https://x.test/jobs/1'),
      updatedAt: T1,
    });
  });

  it.each(['findAllByUrl', 'findByCanonicalUrls'] as const)(
    'repairs a v1-keyed offer to v2 during %s without changing updatedAt',
    async (method) => {
      const storedUrl = 'https://acme.example/careers?department=eng&fbclid=1#backend';
      const lookupUrl = 'https://acme.example/careers?department=eng#backend';
      const v2Key = requireKey(lookupUrl);
      expect(v2Key.startsWith('v2:')).toBe(true);
      // Deliberately store an old v1 key (before tracking removal and listing filter anchor rules).
      await seedOffer({
        id: 'v1-offer',
        url: storedUrl,
        canonicalUrl: 'v1:https://acme.example/careers?department=eng&fbclid=1',
        updatedAt: T1,
      });
      const matches =
        method === 'findAllByUrl'
          ? await service.findAllByUrl(lookupUrl)
          : ((await service.findByCanonicalUrls([v2Key])).get(v2Key) ?? []);
      expect(matches).toMatchObject([{ id: 'v1-offer', url: storedUrl }]);
      expect(
        await database.prisma.jobOffer.findUniqueOrThrow({ where: { id: 'v1-offer' } }),
      ).toMatchObject({
        canonicalUrl: v2Key,
        updatedAt: T1,
      });
    },
  );

  describe('rare URL spellings', () => {
    const rareCases = [
      {
        label: 'userinfo',
        stored: 'https://user:pw@www.getonbrd.com/jobs/programming/backend-acme',
        lookup: 'https://www.getonbrd.com/jobs/programming/backend-acme',
        key: `${CANONICAL_URL_VERSION}:https://www.getonbrd.com/jobs/programming/backend-acme`,
      },
      {
        label: 'escape case',
        stored: 'https://example.com/jobs/dise%c3%b1ador',
        lookup: 'https://example.com/jobs/dise%C3%B1ador',
        key: `${CANONICAL_URL_VERSION}:https://example.com/jobs/dise%C3%B1ador`,
      },
      {
        label: 'escaped unreserved letters',
        stored: 'https://example.com/jobs/%64ev-123',
        lookup: 'https://example.com/jobs/dev-123',
        key: `${CANONICAL_URL_VERSION}:https://example.com/jobs/dev-123`,
      },
      {
        label: 'Unicode host',
        stored: 'https://bücher.example/jobs/1',
        lookup: 'https://xn--bcher-kva.example/jobs/1',
        key: `${CANONICAL_URL_VERSION}:https://xn--bcher-kva.example/jobs/1`,
      },
      {
        label: 'raw non-ASCII path',
        stored: 'https://example.com/empleos/diseñador-1',
        lookup: 'https://example.com/empleos/dise%C3%B1ador-1',
        key: `${CANONICAL_URL_VERSION}:https://example.com/empleos/dise%C3%B1ador-1`,
      },
    ] as const;

    describe.each(rareCases)('$label', ({ stored, lookup, key }) => {
      it.each([
        ['stale (canonicalUrl NULL)', null],
        ['keyed (current canonicalUrl)', key],
      ] as const)('findAllByUrl matches when stored row is %s', async (_state, initialKey) => {
        await seedOffer({ id: 'rare', url: stored, canonicalUrl: initialKey, updatedAt: T1 });
        expect(await service.findAllByUrl(lookup)).toMatchObject([{ id: 'rare', url: stored }]);
        const row = await database.prisma.jobOffer.findUniqueOrThrow({ where: { id: 'rare' } });
        expect(row.canonicalUrl).toBe(key);
        expect(row.updatedAt).toEqual(T1);
      });

      it.each([
        ['stale (canonicalUrl NULL)', null],
        ['keyed (current canonicalUrl)', key],
      ] as const)(
        'findByCanonicalUrls matches when stored row is %s',
        async (_state, initialKey) => {
          await seedOffer({ id: 'rare', url: stored, canonicalUrl: initialKey, updatedAt: T1 });
          const lookupKey = canonicalJobUrlKey(lookup);
          expect(lookupKey).toBe(key);
          const result = await service.findByCanonicalUrls([key]);
          expect(result.get(key)).toMatchObject([{ id: 'rare', url: stored }]);
          const row = await database.prisma.jobOffer.findUniqueOrThrow({ where: { id: 'rare' } });
          expect(row.canonicalUrl).toBe(key);
          expect(row.updatedAt).toEqual(T1);
        },
      );
    });
  });

  describe('ordering of stale and keyed matching offers', () => {
    it.each(['findAllByUrl', 'findByCanonicalUrls'] as const)(
      '%s orders matching offers by firstSeenAt asc, then id asc',
      async (method) => {
        const url = 'https://example.com/jobs/ordered';
        const key = requireKey(url);
        await seedOffer({
          id: 'early-b',
          url: `${url}?utm_source=stale`,
          canonicalUrl: null,
          firstSeenAt: T1,
        });
        await seedOffer({
          id: 'early-a',
          url,
          canonicalUrl: key,
          firstSeenAt: T1,
        });
        await seedOffer({
          id: 'late-a',
          url: `${url}?utm_medium=stale`,
          canonicalUrl: null,
          firstSeenAt: T2,
        });
        const matches =
          method === 'findAllByUrl'
            ? await service.findAllByUrl(url)
            : ((await service.findByCanonicalUrls([key])).get(key) ?? []);
        expect(matches.map((offer) => offer.id)).toEqual(['early-a', 'early-b', 'late-a']);
      },
    );
  });

  describe('database contention handling', () => {
    const contentionErrors = [
      new Prisma.PrismaClientKnownRequestError('Unable to start a transaction in the given time', {
        code: 'P2028',
        clientVersion: '7.10.1',
      }),
      new Prisma.PrismaClientKnownRequestError('busy', {
        code: 'P1008',
        clientVersion: '7.10.1',
        meta: { driverAdapterError: { cause: { originalCode: 'SQLITE_BUSY' } } },
      }),
    ];

    const nonContentionErrors = [
      new Prisma.PrismaClientKnownRequestError('Transaction already closed: ...', {
        code: 'P2028',
        clientVersion: '7.10.1',
      }),
      new Prisma.PrismaClientKnownRequestError('corrupt', {
        code: 'P1008',
        clientVersion: '7.10.1',
        meta: { driverAdapterError: { cause: { originalCode: 'SQLITE_CORRUPT' } } },
      }),
      new Error('unexpected failure'),
    ];

    it.each(contentionErrors)(
      'maps contention errors from repairCanonicalUrls to DatabaseBusyError: %o',
      async (original) => {
        const store = moduleRef.get(JobOfferStore);
        vi.spyOn(store, 'repairCanonicalUrls').mockRejectedValue(original);
        const byUrlError: unknown = await service
          .findAllByUrl('https://example.com/jobs/1')
          .catch((error: unknown) => error);
        expect(byUrlError).toBeInstanceOf(DatabaseBusyError);
        expect((byUrlError as DatabaseBusyError).cause).toBe(original);

        const byKeyError: unknown = await service
          .findByCanonicalUrls([requireKey('https://example.com/jobs/1')])
          .catch((error: unknown) => error);
        expect(byKeyError).toBeInstanceOf(DatabaseBusyError);
        expect((byKeyError as DatabaseBusyError).cause).toBe(original);
      },
    );

    it.each(nonContentionErrors)(
      'propagates non-contention errors from repairCanonicalUrls as is: %o',
      async (original) => {
        const store = moduleRef.get(JobOfferStore);
        vi.spyOn(store, 'repairCanonicalUrls').mockRejectedValue(original);
        await expect(service.findAllByUrl('https://example.com/jobs/1')).rejects.toBe(original);
        await expect(
          service.findByCanonicalUrls([requireKey('https://example.com/jobs/1')]),
        ).rejects.toBe(original);
      },
    );
  });

  describe('abort signal handling in findByCanonicalUrls', () => {
    it('does not repair or query when given an already-aborted signal', async () => {
      const url = 'https://example.com/jobs/aborted';
      await seedOffer({ id: 'stale', url, canonicalUrl: null });
      const prisma = moduleRef.get(PrismaService);
      const transactionSpy = vi.spyOn(prisma, '$transaction');
      const findManySpy = vi.spyOn(prisma.jobOffer, 'findMany');
      const controller = new AbortController();
      controller.abort();

      const result = await service.findByCanonicalUrls([requireKey(url)], controller.signal);

      expect(result).toEqual(new Map());
      expect(transactionSpy).not.toHaveBeenCalled();
      expect(findManySpy).not.toHaveBeenCalled();
      expect(
        (await database.prisma.jobOffer.findUniqueOrThrow({ where: { id: 'stale' } })).canonicalUrl,
      ).toBeNull();
    });

    it('passes the signal to repairCanonicalUrls and skips querying when aborted during repair', async () => {
      const url = 'https://example.com/jobs/aborted-mid-repair';
      const key = requireKey(url);
      await seedOffer({ id: 'keyed', url, canonicalUrl: key });
      const store = moduleRef.get(JobOfferStore);
      const prisma = moduleRef.get(PrismaService);
      const controller = new AbortController();
      const repairSpy = vi.spyOn(store, 'repairCanonicalUrls').mockImplementation(() => {
        controller.abort();
        return Promise.resolve();
      });
      const findManySpy = vi.spyOn(prisma.jobOffer, 'findMany');

      const result = await service.findByCanonicalUrls([key], controller.signal);

      expect(repairSpy).toHaveBeenCalledOnce();
      expect(repairSpy).toHaveBeenCalledWith(controller.signal);
      expect(result).toEqual(new Map());
      expect(findManySpy).not.toHaveBeenCalled();
    });
  });

  it('finds stale URLs with unreserved escapes in the raw path', async () => {
    await seedOffer({ id: 'escaped', url: 'https://x.test/jobs/%7Eabc?utm_source=x' });
    expect(await service.findByUrl('https://x.test/jobs/%7Eabc')).toMatchObject({ id: 'escaped' });
  });

  it('finds distinct offers identified by route fragments', async () => {
    await seedOffer({ id: 'one', url: 'https://board.test/#/job/1' });
    await seedOffer({ id: 'two', url: 'https://board.test/#/job/2' });
    expect(await service.findByUrl('https://board.test/#/job/1')).toMatchObject({ id: 'one' });
    expect(await service.findByUrl('https://board.test/#/job/2')).toMatchObject({ id: 'two' });
  });

  it('hides cross-source duplicates and unpublished offers by default and includes them with includeAll', async () => {
    const canonical = await seedOffer({ id: 'offer-canonical', firstSeenAt: T1 });
    await seedOffer({
      id: 'offer-duplicate',
      source: 'linkedin',
      duplicateOfId: canonical.id,
      firstSeenAt: T2,
    });
    await seedOffer({
      id: 'offer-unpublished',
      unpublishedAt: T3,
      firstSeenAt: T3,
    });

    const defaultResult = await service.query();
    expect(defaultResult.total).toBe(1);
    expect(defaultResult.offers.map((offer) => offer.id)).toEqual(['offer-canonical']);

    const allResult = await service.query({ includeAll: true });
    expect(allResult.total).toBe(3);
    expect(allResult.offers.map((offer) => offer.id)).toEqual([
      'offer-unpublished',
      'offer-duplicate',
      'offer-canonical',
    ]);
  });

  it('orders offers newest first by firstSeenAt DESC with id ASC tie-breaking', async () => {
    await seedOffer({ id: 'offer-b', firstSeenAt: T2 });
    await seedOffer({ id: 'offer-a', firstSeenAt: T2 });
    await seedOffer({ id: 'offer-old', firstSeenAt: T1 });
    await seedOffer({ id: 'offer-newest', firstSeenAt: T3 });

    const result = await service.query();
    expect(result.offers.map((offer) => offer.id)).toEqual([
      'offer-newest',
      'offer-a',
      'offer-b',
      'offer-old',
    ]);
  });

  it('filters by source', async () => {
    await seedOffer({ id: 'gob-1', source: 'getonbrd', firstSeenAt: T1 });
    await seedOffer({ id: 'li-1', source: 'linkedin', firstSeenAt: T2 });
    await seedOffer({ id: 'other-1', source: 'other', firstSeenAt: T3 });

    const single = await service.query({ sources: ['linkedin'] });
    expect(single.offers.map((offer) => offer.id)).toEqual(['li-1']);

    const multi = await service.query({ sources: ['getonbrd', 'linkedin', 'getonbrd'] });
    expect(multi.offers.map((offer) => offer.id)).toEqual(['li-1', 'gob-1']);
  });

  it('filters by since (firstSeenAt >= since)', async () => {
    await seedOffer({ id: 'old', firstSeenAt: T1 });
    await seedOffer({ id: 'boundary', firstSeenAt: T2 });
    await seedOffer({ id: 'recent', firstSeenAt: T3 });

    const result = await service.query({ since: T2 });
    expect(result.total).toBe(2);
    expect(result.offers.map((offer) => offer.id)).toEqual(['recent', 'boundary']);
  });

  it('filters by keywords case- and accent-insensitively on title, company or tags', async () => {
    await seedOffer({
      id: 'title-accent',
      title: 'Práctica Ingeniería de Software',
      company: 'Beta',
      tags: ['Python'],
      firstSeenAt: T1,
    });
    await seedOffer({
      id: 'company-match',
      title: 'Product Designer',
      company: 'MercadoLibre SpA',
      tags: ['Figma'],
      firstSeenAt: T2,
    });
    await seedOffer({
      id: 'tag-accent',
      title: 'Backend Developer',
      company: 'Gamma',
      tags: ['Ñuñoa', 'Node.js'],
      firstSeenAt: T3,
    });
    await seedOffer({
      id: 'no-tags',
      title: 'QA Analyst',
      company: 'Delta',
      tags: Prisma.DbNull,
      firstSeenAt: T4,
    });

    const byTitle = await service.query({ keywords: ['practica'] });
    expect(byTitle.offers.map((offer) => offer.id)).toEqual(['title-accent']);

    const byCompany = await service.query({ keywords: ['MERCADOLIBRE'] });
    expect(byCompany.offers.map((offer) => offer.id)).toEqual(['company-match']);

    const byTagAccent = await service.query({ keywords: ['nunoa'] });
    expect(byTagAccent.offers.map((offer) => offer.id)).toEqual(['tag-accent']);

    // OR semantics across multiple keywords + accurate total when truncated by limit.
    const multi = await service.query({
      keywords: ['practica', 'node.js', 'mercadolibre'],
      limit: 2,
    });
    expect(multi.total).toBe(3);
    expect(multi.offers.map((offer) => offer.id)).toEqual(['tag-accent', 'company-match']);

    // Null tags normalize cleanly to an empty array.
    const qa = await service.query({ keywords: ['qa'] });
    expect(qa.offers[0]?.tags).toEqual([]);

    // Keywords that fold to nothing must throw instead of silently disabling the filter.
    await expect(service.query({ keywords: ['\u0301'] })).rejects.toThrow(RangeError);
    await expect(service.query({ keywords: ['   '] })).rejects.toThrow(RangeError);
  });

  it('runs the keyword path without an interactive transaction and skips rows changed before hydration', async () => {
    await seedOffer({ id: 'kw-old', title: 'TypeScript Dev', firstSeenAt: T1 });
    await seedOffer({ id: 'kw-new', title: 'TypeScript Lead', firstSeenAt: T2 });
    const prisma = moduleRef.get(PrismaService);
    const transactionSpy = vi.spyOn(prisma, '$transaction');
    const delegate = prisma.jobOffer;
    const originalFindMany = delegate.findMany.bind(delegate);
    let calls = 0;
    const findManySpy = vi.spyOn(delegate, 'findMany').mockImplementation(((
      args: Prisma.JobOfferFindManyArgs,
    ) => {
      calls += 1;
      const result = originalFindMany(args);
      if (calls !== 1) return result;
      // Unpublish kw-new right after the candidate scan, before hydration.
      return result.then(async (rows) => {
        await database.prisma.jobOffer.update({
          where: { id: 'kw-new' },
          data: { unpublishedAt: T3 },
        });
        return rows;
      });
    }) as unknown as typeof delegate.findMany);

    const result = await service.query({ keywords: ['typescript'], limit: 2 });

    expect(findManySpy).toHaveBeenCalledTimes(2);
    expect(transactionSpy).not.toHaveBeenCalledWith(expect.any(Function));
    expect(transactionSpy).not.toHaveBeenCalledWith(expect.any(Function), expect.anything());
    expect(result.total).toBe(2);
    expect(result.offers.map((offer) => offer.id)).toEqual(['kw-old']);
  });

  describe('--new semantics (latest finished run per source and profile)', () => {
    it('keeps profile A offers new after a later scrape of profile B on the same source inserts nothing', async () => {
      const profileA = await seedProfile('Profile A');
      const profileB = await seedProfile('Profile B');

      await database.prisma.scrapeRun.createMany({
        data: [
          {
            source: 'getonbrd',
            searchProfileId: profileA.id,
            status: 'succeeded',
            startedAt: T1,
            finishedAt: T1,
            inserted: 1,
          },
          {
            source: 'getonbrd',
            searchProfileId: profileB.id,
            status: 'succeeded',
            startedAt: T2,
            finishedAt: T2,
            inserted: 0,
          },
        ],
      });

      await seedOffer({ id: 'offer-x', source: 'getonbrd', firstSeenAt: T1 });

      const result = await service.query({ onlyNew: true });
      expect(result.total).toBe(1);
      expect(result.offers.map((offer) => offer.id)).toEqual(['offer-x']);
    });

    it('ignores later failed and running runs when determining the latest finished run', async () => {
      const profileA = await seedProfile('Profile A');

      await database.prisma.scrapeRun.createMany({
        data: [
          {
            source: 'getonbrd',
            searchProfileId: profileA.id,
            status: 'partial',
            startedAt: T1,
            finishedAt: T1,
            inserted: 1,
          },
          {
            source: 'getonbrd',
            searchProfileId: profileA.id,
            status: 'failed',
            startedAt: T2,
            finishedAt: T2,
          },
          {
            source: 'getonbrd',
            searchProfileId: profileA.id,
            status: 'running',
            startedAt: T3,
          },
        ],
      });

      await seedOffer({ id: 'offer-from-finished', source: 'getonbrd', firstSeenAt: T1 });
      // An offer inserted during an in-progress run is not yet part of a finished run.
      await seedOffer({ id: 'offer-from-running', source: 'getonbrd', firstSeenAt: T3 });

      const result = await service.query({ onlyNew: true });
      expect(result.total).toBe(1);
      expect(result.offers.map((offer) => offer.id)).toEqual(['offer-from-finished']);
    });

    it('replaces previous offers of profile A when a second finished run of profile A inserts Y', async () => {
      const profileA = await seedProfile('Profile A');

      await database.prisma.scrapeRun.createMany({
        data: [
          {
            source: 'getonbrd',
            searchProfileId: profileA.id,
            status: 'succeeded',
            startedAt: T1,
            finishedAt: T1,
            inserted: 1,
          },
          {
            source: 'getonbrd',
            searchProfileId: profileA.id,
            status: 'succeeded',
            startedAt: T3,
            finishedAt: T3,
            inserted: 1,
          },
        ],
      });

      await seedOffer({ id: 'offer-x-old', source: 'getonbrd', firstSeenAt: T1 });
      await seedOffer({ id: 'offer-y-new', source: 'getonbrd', firstSeenAt: T3 });

      const result = await service.query({ onlyNew: true });
      expect(result.total).toBe(1);
      expect(result.offers.map((offer) => offer.id)).toEqual(['offer-y-new']);
    });

    it('ignores runs of deleted profiles (searchProfileId null) and excludes sources without finished runs', async () => {
      const profileA = await seedProfile('Profile A');

      await database.prisma.scrapeRun.createMany({
        data: [
          {
            source: 'getonbrd',
            searchProfileId: profileA.id,
            status: 'succeeded',
            startedAt: T1,
            finishedAt: T1,
          },
          {
            source: 'getonbrd',
            searchProfileId: profileA.id,
            status: 'succeeded',
            startedAt: T3,
            finishedAt: T3,
          },
          {
            source: 'linkedin',
            searchProfileId: profileA.id,
            status: 'partial',
            startedAt: T2,
            finishedAt: T2,
          },
          // Deleted profile run: must be ignored even though it succeeded.
          {
            source: 'getonbrd',
            searchProfileId: null,
            status: 'succeeded',
            startedAt: T5,
            finishedAt: T5,
          },
          {
            source: 'only-failed',
            searchProfileId: profileA.id,
            status: 'failed',
            startedAt: T4,
            finishedAt: T4,
          },
        ],
      });

      await seedOffer({ id: 'gob-old', source: 'getonbrd', firstSeenAt: T1 });
      await seedOffer({ id: 'gob-new', source: 'getonbrd', firstSeenAt: T3 });
      await seedOffer({ id: 'gob-deleted-profile', source: 'getonbrd', firstSeenAt: T5 });
      await seedOffer({ id: 'li-new', source: 'linkedin', firstSeenAt: T2 });
      await seedOffer({ id: 'failed-only-offer', source: 'only-failed', firstSeenAt: T4 });
      await seedOffer({ id: 'norun-offer', source: 'other', firstSeenAt: T5 });

      const newOffers = await service.query({ onlyNew: true });
      expect(newOffers.total).toBe(2);
      expect(newOffers.offers.map((offer) => offer.id)).toEqual(['gob-new', 'li-new']);

      // Combining --new with --source on a source without finished runs returns nothing.
      const noRuns = await service.query({ onlyNew: true, sources: ['only-failed'] });
      expect(noRuns).toEqual({ offers: [], total: 0 });

      // Combining --new with --since intersects both conditions.
      const intersected = await service.query({ onlyNew: true, since: T3 });
      expect(intersected.offers.map((offer) => offer.id)).toEqual(['gob-new']);
    });

    it('returns nothing for --new when no finished scrape runs exist', async () => {
      await seedOffer({ id: 'only-offer', firstSeenAt: T1 });

      const result = await service.query({ onlyNew: true });
      expect(result).toEqual({ offers: [], total: 0 });
    });
  });

  it('applies limit while preserving total count and rejects invalid limits', async () => {
    await seedOffer({ id: 'o-1', firstSeenAt: T1 });
    await seedOffer({ id: 'o-2', firstSeenAt: T2 });
    await seedOffer({ id: 'o-3', firstSeenAt: T3 });

    const limited = await service.query({ limit: 2 });
    expect(limited.total).toBe(3);
    expect(limited.offers.map((offer) => offer.id)).toEqual(['o-3', 'o-2']);

    const unlimited = await service.query();
    expect(unlimited.total).toBe(3);
    expect(unlimited.offers).toHaveLength(3);

    await expect(service.query({ limit: 0 })).rejects.toThrow(RangeError);
    await expect(service.query({ limit: -1 })).rejects.toThrow(RangeError);
    await expect(service.query({ limit: 1.5 })).rejects.toThrow(RangeError);
  });
});
