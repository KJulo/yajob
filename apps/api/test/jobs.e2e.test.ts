import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ORPCError, ORPCModule } from '@orpc/nest';
import { contract } from '@yajob/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CoreModule } from '../src/core.module.js';
import { DatabaseBusyError, Prisma, PrismaService } from '../src/database/index.js';
import {
  DiscoveryModule,
  InvalidJobOfferQueryError,
  JobOfferQueryService,
  JobProviderRegistry,
  SearchProfileNotFoundError,
  SearchProfileValidationError,
} from '../src/modules/discovery/index.js';
import { RestModule } from '../src/rest/rest.module.js';
import { createTestDatabase, type TestDatabase } from './database.js';
import { expectDeclaredError } from './rest-error-contract.js';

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
          source: id === 'c' ? 'getonbrd' : 'linkedin',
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
        source: 'linkedin',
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
      `${base}/jobs?keyword=developer&workMode=remote&source=linkedin&profile=p`,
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
        source: 'linkedin',
        externalId: 'new',
        title: 'New',
        company: 'Company',
        url: 'https://example.com/new',
        firstSeenAt: new Date('2026-01-01'),
      },
    });
    const cases: [string, string[]][] = [
      ['source=getonbrd&source=linkedin&workMode=onsite', ['c']],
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
    expect(((await (await fetch(`${base}/jobs?source=getonbrd`)).json()) as Page).total).toBe(0);
    expect(
      ((await (await fetch(`${base}/jobs?source=getonbrd&includeAll=true`)).json()) as Page).total,
    ).toBe(1);
  });
  it('keeps the first page keyword total when matching offers change', async () => {
    const first = (await (await fetch(`${base}/jobs?keyword=engineer&limit=1`)).json()) as Page;
    await db.prisma.jobOffer.create({
      data: {
        id: 'new-match',
        source: 'linkedin',
        externalId: 'new-match',
        title: 'Engineer',
        company: 'Company',
        url: 'https://example.com/new-match',
        firstSeenAt: new Date('2026-01-01'),
      },
    });
    const second = (await (
      await fetch(`${base}/jobs?keyword=engineer&limit=1&cursor=${first.nextCursor ?? ''}`)
    ).json()) as Page;
    expect(second.total).toBe(2);
    expect(second.items.map((item) => item.id)).toEqual(['c']);
  });
  it('validates sources and cursor totals and accepts legacy cursors', async () => {
    for (const query of ['source=linkdin', 'source=']) {
      const response = await fetch(`${base}/jobs?${query}`);
      expect(response.status).toBe(400);
      const body = (await response.json()) as { message: string; data: unknown };
      expect(body.message).toContain('linkedin');
      expect(body.data).toEqual({ field: 'source' });
    }
    const first = (await (await fetch(`${base}/jobs?keyword=engineer&limit=1`)).json()) as Page;
    const cursor = JSON.parse(Buffer.from(first.nextCursor ?? '', 'base64url').toString()) as {
      firstSeenAt: string;
      id: string;
      total?: number;
      filters?: string;
    };
    expect(cursor.total).toBe(2);
    expect(cursor.filters).toMatch(/^[0-9a-f]{16}$/);
    delete cursor.total;
    delete cursor.filters;
    const legacy = Buffer.from(JSON.stringify(cursor)).toString('base64url');
    const second = (await (
      await fetch(`${base}/jobs?keyword=engineer&limit=1&cursor=${legacy}`)
    ).json()) as Page;
    expect(second.items.map((item) => item.id)).toEqual(['c']);
    expect(second.total).toBe(2);
    for (const total of [-1, 1.5, '2']) {
      const invalid = Buffer.from(JSON.stringify({ ...cursor, total })).toString('base64url');
      const response = await fetch(`${base}/jobs?cursor=${invalid}`);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ data: { field: 'cursor' } });
    }
  });
  it('reports when no sources are registered', async () => {
    const spy = vi.spyOn(app.get(JobProviderRegistry), 'sources').mockReturnValueOnce([]);
    const stored = vi
      .spyOn(app.get(JobOfferQueryService), 'storedSources')
      .mockResolvedValueOnce([]);
    try {
      const response = await fetch(`${base}/jobs?source=unknown`);
      expect(response.status).toBe(400);
      const body = (await response.json()) as { message: string };
      expect(body.message).toContain('Valid sources: none.');
    } finally {
      spy.mockRestore();
      stored.mockRestore();
    }
  });
  it('uses the cursor predicate for later keyword candidate reads', async () => {
    const first = (await (await fetch(`${base}/jobs?keyword=engineer&limit=1`)).json()) as Page;
    const findMany = vi.spyOn(app.get(PrismaService).jobOffer, 'findMany');
    try {
      await fetch(`${base}/jobs?keyword=engineer&limit=1&cursor=${first.nextCursor ?? ''}`);
      expect(findMany.mock.calls[0]?.[0]).toMatchObject({
        take: 5000,
        where: {
          AND: [
            expect.anything(),
            {
              OR: [
                { firstSeenAt: { lt: new Date('2025-01-01T00:00:00.000Z') } },
                { firstSeenAt: new Date('2025-01-01T00:00:00.000Z'), id: { gt: 'a' } },
              ],
            },
          ],
        },
      });
    } finally {
      findMany.mockRestore();
    }
  });
  it('reuses totals for equivalent folded and reordered keyword filters', async () => {
    const first = (await (
      await fetch(`${base}/jobs?keyword=developer&keyword=engineer&limit=1`)
    ).json()) as Page;
    const findMany = vi.spyOn(app.get(PrismaService).jobOffer, 'findMany');
    try {
      const next = await fetch(
        `${base}/jobs?keyword=ENGINEER&keyword=${encodeURIComponent('DÉVELOPER')}&limit=1&cursor=${first.nextCursor ?? ''}`,
      );
      expect(next.status).toBe(200);
      expect(((await next.json()) as Page).total).toBe(3);
      expect(findMany.mock.calls[0]?.[0]).toMatchObject({
        where: {
          AND: [
            expect.anything(),
            {
              OR: [
                { firstSeenAt: { lt: new Date('2025-01-01T00:00:00.000Z') } },
                { firstSeenAt: new Date('2025-01-01T00:00:00.000Z'), id: { gt: 'a' } },
              ],
            },
          ],
        },
      });
    } finally {
      findMany.mockRestore();
    }
  });
  it('recounts when a keyword cursor is used with different filters', async () => {
    for (const id of ['d', 'e', 'f']) {
      await db.prisma.jobOffer.create({
        data: {
          id,
          source: 'linkedin',
          externalId: id,
          title: 'Designer',
          company: 'Company',
          url: `https://example.com/${id}`,
          firstSeenAt: new Date('2025-01-01T00:00:00.000Z'),
        },
      });
    }
    const first = (await (await fetch(`${base}/jobs?keyword=engineer&limit=1`)).json()) as Page;
    const next = (await (
      await fetch(`${base}/jobs?keyword=designer&limit=1&cursor=${first.nextCursor ?? ''}`)
    ).json()) as Page;
    expect(first.total).toBe(2);
    expect(next.total).toBe(3);
    expect(next.items.map((item) => item.id)).toEqual(['d']);
  });
  it('accepts sources present in stored offers and rejects unknown sources', async () => {
    await db.prisma.jobOffer.create({
      data: {
        id: 'old',
        source: 'oldboard',
        externalId: 'old',
        title: 'Old',
        company: 'Company',
        url: 'https://example.com/old',
      },
    });
    const response = await fetch(`${base}/jobs?source=oldboard`);
    expect(response.status).toBe(200);
    expect(((await response.json()) as Page).items.map((item) => item.id)).toEqual(['old']);
    const unknown = await fetch(`${base}/jobs?source=linkdin`);
    expect(unknown.status).toBe(400);
    const body = (await unknown.json()) as { message: string; data: unknown };
    expect(body.message).toContain('oldboard');
    expect(body.data).toEqual({ field: 'source' });
  });
  it('queries grouped stored sources only for unregistered sources', async () => {
    const groupBy = vi.spyOn(app.get(PrismaService).jobOffer, 'groupBy');
    try {
      expect((await fetch(`${base}/jobs?source=linkedin`)).status).toBe(200);
      expect(groupBy).not.toHaveBeenCalled();
      expect((await fetch(`${base}/jobs?source=linkdin`)).status).toBe(400);
      expect(groupBy).toHaveBeenCalledOnce();
      expect(groupBy.mock.calls[0]?.[0]).toMatchObject({ by: ['source'] });
    } finally {
      groupBy.mockRestore();
    }
  });
  it('recounts new keyword totals when a newer scrape completes', async () => {
    const oldTime = new Date('2025-01-01T00:00:00.000Z');
    const newTime = new Date('2025-02-01T00:00:00.000Z');
    await db.prisma.jobOffer.update({ where: { id: 'b' }, data: { title: 'Engineer' } });
    await db.prisma.scrapeRun.create({
      data: { source: 'linkedin', searchProfileId: 'p', status: 'succeeded', startedAt: oldTime },
    });
    const first = (await (
      await fetch(`${base}/jobs?new=true&keyword=engineer&limit=1`)
    ).json()) as Page;
    expect(first.total).toBe(2);
    expect(first.nextCursor).not.toBeNull();
    for (const id of ['d', 'e', 'f']) {
      await db.prisma.jobOffer.create({
        data: {
          id,
          source: 'linkedin',
          externalId: id,
          title: 'Engineer',
          company: 'Company',
          url: `https://example.com/${id}`,
          firstSeenAt: newTime,
        },
      });
    }
    await db.prisma.scrapeRun.create({
      data: { source: 'linkedin', searchProfileId: 'p', status: 'succeeded', startedAt: newTime },
    });
    const next = (await (
      await fetch(`${base}/jobs?new=true&keyword=engineer&limit=1&cursor=${first.nextCursor ?? ''}`)
    ).json()) as Page;
    expect(next.total).toBe(3);
  });
  it('does not include paging metadata in non-keyword cursors', async () => {
    const page = (await (await fetch(`${base}/jobs?limit=1`)).json()) as Page;
    const decoded = JSON.parse(
      Buffer.from(page.nextCursor ?? '', 'base64url').toString(),
    ) as unknown;
    expect(decoded).toEqual({ firstSeenAt: '2025-01-01T00:00:00.000Z', id: 'a' });
  });
  it('reports fieldless validation errors without fabricated data', async () => {
    const spy = vi
      .spyOn(app.get(JobOfferQueryService), 'query')
      .mockRejectedValueOnce(new SearchProfileValidationError(['Invalid profile.']));
    try {
      const response = await fetch(`${base}/jobs`);
      await expectDeclaredError(
        response.clone(),
        'BAD_REQUEST',
        400,
        contract.jobs.list['~orpc'].errorMap.BAD_REQUEST,
      );
      const body = (await response.json()) as { message: string; data?: unknown };
      expect(body.message).toBe('Invalid profile.');
      expect(body.data).toBeUndefined();
      expect(
        contract.jobs.list['~orpc'].errorMap.BAD_REQUEST.data.safeParse(body.data).success,
      ).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });
  it('rejects invalid cursor totals in the service', async () => {
    for (const total of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      await expect(
        app
          .get(JobOfferQueryService)
          .query({ cursor: { firstSeenAt: new Date(), id: 'a', total } }),
      ).rejects.toMatchObject({ field: 'cursor' });
    }
  });
  it('rejects malformed cursor filter hashes', async () => {
    for (const filters of ['ABCDEF0123456789', 'short', 123]) {
      const cursor = Buffer.from(
        JSON.stringify({ firstSeenAt: '2025-01-01T00:00:00.000Z', id: 'a', filters }),
      ).toString('base64url');
      const response = await fetch(`${base}/jobs?cursor=${cursor}`);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ data: { field: 'cursor' } });
    }
  });
  it('reports keyword errors with a field and message', async () => {
    const response = await fetch(`${base}/jobs?keyword=${encodeURIComponent('\u0301')}`);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      message: 'Keyword filter contains no searchable characters.',
      data: { field: 'keyword' },
    });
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
        { source: 'linkedin', searchProfileId: 'p', status: 'succeeded', startedAt: monday },
        { source: 'linkedin', searchProfileId: 'q', status: 'succeeded', startedAt: tuesday },
      ],
    });
    for (const [id, firstSeenAt] of [
      ['monday', monday],
      ['tuesday', tuesday],
    ] as const) {
      await db.prisma.jobOffer.create({
        data: {
          id,
          source: 'linkedin',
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
  it('emits each declared error shape on each jobs route', async () => {
    const errors = {
      UNAUTHORIZED: { status: 401, error: () => new ORPCError('UNAUTHORIZED') },
      BAD_REQUEST: {
        status: 400,
        error: () => new InvalidJobOfferQueryError('Bad keyword', 'keyword'),
      },
      NOT_FOUND: { status: 404, error: () => new SearchProfileNotFoundError('unknown') },
      SERVICE_UNAVAILABLE: { status: 503, error: () => new DatabaseBusyError(null) },
    };
    for (const [route, path, method] of [
      [contract.jobs.list, '/jobs', 'query'],
      [contract.jobs.get, '/jobs/a', 'getDetails'],
    ] as const) {
      for (const code of Object.keys(route['~orpc'].errorMap) as (keyof typeof errors)[]) {
        const entry = errors[code];
        const spy = vi
          .spyOn(app.get(JobOfferQueryService), method)
          .mockRejectedValueOnce(entry.error());
        try {
          await expectDeclaredError(
            await fetch(`${base}${path}`),
            code,
            entry.status,
            route['~orpc'].errorMap[code],
          );
        } finally {
          spy.mockRestore();
        }
      }
    }
    const missing = await fetch(`${base}/jobs/missing`);
    await expectDeclaredError(
      missing,
      'NOT_FOUND',
      404,
      contract.jobs.get['~orpc'].errorMap.NOT_FOUND,
    );
  });
  it('validates the existing input validation error data against the declared shape', async () => {
    const response = await fetch(`${base}/jobs?limit=0`);
    expect(response.status).toBe(400);
    const body = (await response.json()) as { data?: { issues?: unknown[] }; message?: string };
    expect(body.message).toEqual(expect.any(String));
    expect(Array.isArray(body.data?.issues)).toBe(true);
    expect(body.data?.issues?.length).toBeGreaterThan(0);
    expect(contract.jobs.list['~orpc'].errorMap.BAD_REQUEST.data.safeParse(body.data).success).toBe(
      true,
    );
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
    const responses = (spec.paths['/jobs'] as { get: { responses: Record<string, unknown> } }).get
      .responses;
    expect(responses['400']).toMatchObject({
      content: {
        'application/json': {
          schema: {
            oneOf: [
              {
                properties: {
                  data: {
                    properties: { field: { type: 'string' }, issues: { type: 'array', items: {} } },
                  },
                },
              },
              {},
            ],
          },
        },
      },
    });
    expect(responses['404']).toMatchObject({
      content: {
        'application/json': {
          schema: {
            oneOf: [
              {
                properties: {
                  data: { properties: { resource: { enum: ['profile', 'job', 'source'] } } },
                },
              },
              {},
            ],
          },
        },
      },
    });
  });
});
