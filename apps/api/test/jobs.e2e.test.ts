import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ORPCModule } from '@orpc/nest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CoreModule } from '../src/core.module.js';
import { DatabaseBusyError, Prisma, PrismaService } from '../src/database/index.js';
import { DiscoveryModule, JobOfferQueryService } from '../src/modules/discovery/index.js';
import { RestModule } from '../src/rest/rest.module.js';
import { createTestDatabase, type TestDatabase } from './database.js';

interface Page {
  items: { id: string }[];
  total: number;
  nextCursor: string | null;
}

describe('jobs REST', () => {
  let app: INestApplication;
  let db: TestDatabase;
  let base: string;
  let previous: string | undefined;
  beforeEach(async () => {
    db = await createTestDatabase();
    previous = process.env.DATABASE_URL;
    process.env.DATABASE_URL = db.url;
    for (const id of ['a', 'b', 'c'])
      await db.prisma.jobOffer.create({
        data: {
          id,
          source: id === 'c' ? 'other' : 'test',
          externalId: id,
          title: id === 'b' ? 'Déveloper' : 'Engineer',
          company: 'Company',
          url: `https://example.com/${id}`,
          workMode: id === 'c' ? 'onsite' : 'remote',
          firstSeenAt: new Date('2025-01-01T00:00:00.000Z'),
          description: 'details',
        },
      });
    await db.prisma.searchProfile.create({
      data: { id: 'p', name: 'profile', includeKeywords: [], excludeKeywords: [], workModes: [] },
    });
    await db.prisma.jobOfferMatch.create({
      data: { jobOfferId: 'b', searchProfileId: 'p', matchedKeywords: [], relevanceScore: 1 },
    });
    const mod = await Test.createTestingModule({
      imports: [
        CoreModule.forRoot({ logDestination: 'stdout' }),
        ORPCModule.forRoot({}),
        DiscoveryModule,
        RestModule,
      ],
    }).compile();
    app = mod.createNestApplication({ logger: false });
    app.setGlobalPrefix('/api/v1');
    await app.listen(0, '127.0.0.1');
    base = `${await app.getUrl()}/api/v1`;
  });
  afterEach(async () => {
    await app.close();
    if (previous === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previous;
    await db.cleanup();
  });
  it('paginates equal timestamps and maintains totals despite insertion', async () => {
    const first = (await (await fetch(`${base}/jobs?limit=1`)).json()) as Page;
    expect(first.total).toBe(3);
    expect(first.items[0]?.id).toBe('a');
    await db.prisma.jobOffer.create({
      data: {
        id: 'new',
        source: 'test',
        externalId: 'new',
        title: 'New',
        company: 'Company',
        url: 'https://example.com/new',
        firstSeenAt: new Date('2026-01-01'),
      },
    });
    const second = (await (
      await fetch(`${base}/jobs?limit=1&cursor=${first.nextCursor ?? ''}`)
    ).json()) as Page;
    expect(second.items[0]?.id).toBe('b');
    expect(second.total).toBe(4);
    const third = (await (
      await fetch(`${base}/jobs?limit=1&cursor=${second.nextCursor ?? ''}`)
    ).json()) as Page;
    expect(third.items[0]?.id).toBe('c');
    expect(third.nextCursor).toBeNull();
  });
  it('filters and validates', async () => {
    const response = await fetch(
      `${base}/jobs?keyword=developer&workMode=remote&source=test&profile=p`,
    );
    expect(response.status).toBe(200);
    expect(((await response.json()) as Page).items.map((x: { id: string }) => x.id)).toEqual(['b']);
    for (const query of [
      'profile=missing',
      'limit=0',
      'cursor=oops',
      'since=invalid',
      'workMode=invalid',
    ]) {
      const r = await fetch(`${base}/jobs?${query}`);
      expect(r.status, query).toBe(query.startsWith('profile') ? 404 : 400);
    }
  });
  it('walks keyword pages and applies the remaining filters', async () => {
    const first = (await (await fetch(`${base}/jobs?keyword=engineer&limit=1`)).json()) as Page;
    expect(first.total).toBe(2);
    expect(first.items.map((row) => row.id)).toEqual(['a']);
    const next = (await (
      await fetch(`${base}/jobs?keyword=engineer&limit=1&cursor=${first.nextCursor ?? ''}`)
    ).json()) as Page;
    expect(next.items.map((row) => row.id)).toEqual(['c']);
    expect(next.total).toBe(2);
    expect(next.nextCursor).toBeNull();
    await db.prisma.jobOffer.create({
      data: {
        id: 'new',
        source: 'test',
        externalId: 'new',
        title: 'New',
        company: 'Company',
        url: 'https://example.com/new',
        firstSeenAt: new Date('2026-01-01'),
      },
    });
    const cases: [string, string[]][] = [
      ['source=other&source=test&workMode=onsite', ['c']],
      ['since=2025-06-01T00%3A00%3A00Z', ['new']],
      ['new=true', []],
      ['new=false&profile=p', ['b']],
    ];
    for (const [query, expected] of cases) {
      const page = (await (await fetch(`${base}/jobs?${query}`)).json()) as Page;
      expect(
        page.items.map((row) => row.id),
        query,
      ).toEqual(expected);
    }
    await db.prisma.jobOffer.update({ where: { id: 'c' }, data: { unpublishedAt: new Date() } });
    expect(((await (await fetch(`${base}/jobs?source=other`)).json()) as Page).total).toBe(0);
    expect(
      ((await (await fetch(`${base}/jobs?source=other&includeAll=true`)).json()) as Page).total,
    ).toBe(1);
  });
  it('uses only the selected profile latest runs for new offers', async () => {
    const monday = new Date('2025-02-03T00:00:00.000Z');
    const tuesday = new Date('2025-02-04T00:00:00.000Z');
    await db.prisma.searchProfile.create({
      data: {
        id: 'q',
        name: 'other profile',
        includeKeywords: [],
        excludeKeywords: [],
        workModes: [],
      },
    });
    await db.prisma.scrapeRun.createMany({
      data: [
        { source: 'test', searchProfileId: 'p', status: 'succeeded', startedAt: monday },
        { source: 'test', searchProfileId: 'q', status: 'succeeded', startedAt: tuesday },
      ],
    });
    for (const [id, firstSeenAt] of [
      ['monday', monday],
      ['tuesday', tuesday],
    ] as const) {
      await db.prisma.jobOffer.create({
        data: {
          id,
          source: 'test',
          externalId: id,
          title: id,
          company: 'Company',
          url: `https://example.com/${id}`,
          firstSeenAt,
        },
      });
      await db.prisma.jobOfferMatch.create({
        data: { jobOfferId: id, searchProfileId: 'p', matchedKeywords: [], relevanceScore: 1 },
      });
    }
    const page = (await (await fetch(`${base}/jobs?profile=p&new=true`)).json()) as Page;
    expect(page.items.map((row) => row.id)).toEqual(['monday']);
  });
  it('applies a cursor without a limit while retaining the total', async () => {
    const page = await app
      .get(JobOfferQueryService)
      .query({ cursor: { firstSeenAt: new Date('2025-01-01T00:00:00.000Z'), id: 'a' } });
    expect(page.offers.map((row) => row.id)).toEqual(['b', 'c']);
    expect(page.total).toBe(3);
  });
  it('gets details and returns not found', async () => {
    const r = await fetch(`${base}/jobs/b`);
    expect(r.status).toBe(200);
    expect(((await r.json()) as { description: string }).description).toBe('details');
    expect((await fetch(`${base}/jobs/missing`)).status).toBe(404);
  });
  it('reports database contention with retry header', async () => {
    const spy = vi
      .spyOn(app.get(JobOfferQueryService), 'query')
      .mockRejectedValueOnce(new DatabaseBusyError(null));
    try {
      const r = await fetch(`${base}/jobs`);
      expect(r.status).toBe(503);
      expect(r.headers.get('retry-after')).toBe('1');
    } finally {
      spy.mockRestore();
    }
  });
  it('maps contention from Prisma reads through HTTP', async () => {
    const prisma = app.get(PrismaService);
    const busy = new Prisma.PrismaClientKnownRequestError(
      'Unable to start a transaction in the given time',
      { code: 'P2028', clientVersion: '7.10.1' },
    );
    const profileSpy = vi.spyOn(prisma.searchProfile, 'findUnique').mockRejectedValueOnce(busy);
    try {
      const response = await fetch(`${base}/jobs?profile=p`);
      expect(response.status).toBe(503);
      expect(response.headers.get('retry-after')).toBe('1');
    } finally {
      profileSpy.mockRestore();
    }
    const offerSpy = vi.spyOn(prisma.jobOffer, 'findUnique').mockRejectedValueOnce(busy);
    try {
      const response = await fetch(`${base}/jobs/b`);
      expect(response.status).toBe(503);
      expect(response.headers.get('retry-after')).toBe('1');
    } finally {
      offerSpy.mockRestore();
    }
    const listSpy = vi.spyOn(prisma.jobOffer, 'findMany').mockRejectedValueOnce(busy);
    try {
      const response = await fetch(`${base}/jobs?keyword=engineer`);
      expect(response.status).toBe(503);
      expect(response.headers.get('retry-after')).toBe('1');
    } finally {
      listSpy.mockRestore();
    }
  });
  it('propagates unrelated RangeError as a 500', async () => {
    const spy = vi
      .spyOn(app.get(JobOfferQueryService), 'query')
      .mockRejectedValueOnce(new RangeError('unexpected'));
    try {
      expect((await fetch(`${base}/jobs`)).status).toBe(500);
    } finally {
      spy.mockRestore();
    }
  });
  it('serves the OpenAPI document', async () => {
    const r = await fetch(`${base}/openapi.json`);
    expect(r.status).toBe(200);
    const spec = (await r.json()) as { paths: Record<string, unknown>; servers: { url: string }[] };
    expect(spec.servers).toContainEqual({ url: '/api/v1' });
    expect(spec.paths['/jobs']).toBeDefined();
    const list = spec.paths['/jobs'] as { get: { parameters: { name: string }[] } };
    expect(list.get.parameters.map((parameter) => parameter.name)).toEqual(
      expect.arrayContaining([
        'source',
        'since',
        'keyword',
        'new',
        'includeAll',
        'workMode',
        'profile',
        'limit',
        'cursor',
      ]),
    );
    expect(spec.paths['/jobs/{id}']).toBeDefined();
  });
});
