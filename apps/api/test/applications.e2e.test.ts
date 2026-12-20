import type { INestApplication } from '@nestjs/common';
import { request as httpRequest } from 'node:http';
import { connect } from 'node:net';
import { Test } from '@nestjs/testing';
import { ORPCError, ORPCModule } from '@orpc/nest';
import { contract } from '@yajob/shared';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { runCli } from '../src/cli/run-cli.js';
import { CoreModule } from '../src/core.module.js';
import { DatabaseBusyError, Prisma, PrismaService } from '../src/database/index.js';
import {
  ApplicationsModule,
  ApplicationsService,
  InvalidApplicationInputError,
  ApplicationNotFoundError,
  DuplicateApplicationError,
  InvalidStatusTransitionError,
} from '../src/modules/applications/index.js';
import { DiscoveryModule, JobOfferQueryService } from '../src/modules/discovery/index.js';
import { HealthModule } from '../src/modules/health/index.js';
import { RestModule } from '../src/rest/rest.module.js';
import { createTestDatabase, type TestDatabase } from './database.js';
import { expectDeclaredError } from './rest-error-contract.js';

describe('applications REST', () => {
  let app: INestApplication;
  let db: TestDatabase;
  let base: string;
  let previous: string | undefined;
  const request = (path: string, method = 'GET', body?: object) =>
    fetch(`${base}${path}`, {
      method,
      ...(body && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    });
  beforeAll(async () => {
    db = await createTestDatabase();
    previous = process.env.DATABASE_URL;
    process.env.DATABASE_URL = db.url;
    for (const id of ['link', 'owned'])
      await db.prisma.jobOffer.create({
        data: {
          id,
          source: 'test',
          externalId: id,
          title: id,
          company: 'Company',
          url: `https://example.com/${id}`,
        },
      });
    const mod = await Test.createTestingModule({
      imports: [
        CoreModule.forRoot({
          logDestination: 'stdout',
          envDefaults: {
            HOST: 'api.example.local',
            ALLOWED_HOSTS: 'extra.example.local,x',
            ALLOWED_ORIGINS: 'http://localhost:3000,https://extra.example.local',
          },
        }),
        ORPCModule.forRoot({}),
        DiscoveryModule,
        ApplicationsModule,
        HealthModule,
        RestModule,
      ],
    }).compile();
    app = mod.createNestApplication({ logger: false });
    app.setGlobalPrefix('/api/v1');
    await app.listen(0, '127.0.0.1');
    base = `${await app.getUrl()}/api/v1`;
  });
  afterAll(async () => {
    await app.close();
    if (previous === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previous;
    await db.cleanup();
  });
  it('applies, links, filters, and returns history and contacts', async () => {
    const created = await request('/applications', 'POST', {
      url: 'https://example.com/bare',
      status: 'saved',
      note: 'first',
    });
    expect(created.status).toBe(201);
    const data = (await created.json()) as { application: { id: string } };
    expect(data.application).not.toHaveProperty('canonicalUrl');
    const id = data.application.id;
    const duplicate = await request('/applications', 'POST', { url: 'https://example.com/bare' });
    expect(duplicate.status).toBe(409);
    expect(await duplicate.json()).toMatchObject({ data: { reason: 'url', applicationId: id } });
    await db.prisma.contact.create({ data: { applicationId: id, name: 'Recruiter' } });
    expect((await request(`/applications/${id}/notes`, 'POST', { text: 'second' })).status).toBe(
      201,
    );
    const detail = (await (await request(`/applications/${id}`)).json()) as {
      events: { type: string }[];
      contacts: { name: string }[];
    };
    expect(detail.events.map((event) => event.type)).toEqual(['created', 'note', 'note']);
    expect(detail.contacts[0]?.name).toBe('Recruiter');
    expect(
      (
        (await (await request('/applications?status=saved&status=offer')).json()) as {
          items: { id: string }[];
        }
      ).items.map((row) => row.id),
    ).toContain(id);
    expect(
      (
        (await (await request('/applications?updatedSince=2099-01-01T00%3A00%3A00Z')).json()) as {
          items: unknown[];
        }
      ).items,
    ).toEqual([]);
    const bare = await request('/applications', 'POST', {
      url: 'https://example.com/link',
      status: 'saved',
    });
    expect(bare.status).toBe(201); // The stored offer is linked immediately.
    expect(await bare.json()).toMatchObject({
      kind: 'created',
      application: { jobOfferId: 'link' },
    });
    await db.prisma.application.create({
      data: { url: 'https://example.com/owned-old', jobOfferId: 'owned', status: 'rejected' },
    });
    const owned = await request('/applications', 'POST', { jobId: 'owned' });
    expect(owned.status).toBe(201);
    expect(await owned.json()).toMatchObject({
      kind: 'created',
      offerOwner: { status: 'rejected' },
    });
    await db.prisma.application.create({
      data: { url: 'https://example.com/link-later', status: 'saved' },
    });
    await db.prisma.jobOffer.create({
      data: {
        id: 'later',
        source: 'test',
        externalId: 'later',
        title: 'Later',
        company: 'Company',
        url: 'https://example.com/link-later',
      },
    });
    const linked = await request('/applications', 'POST', {
      url: 'https://example.com/link-later',
    });
    expect(linked.status).toBe(200);
    expect(await linked.json()).toMatchObject({
      kind: 'linked',
      application: { jobOfferId: 'later' },
    });
  });
  it('validates requests, status changes and follow-ups', async () => {
    for (const body of [{}, { url: 'https://example.com/x', jobId: 'link' }])
      expect((await request('/applications', 'POST', body)).status).toBe(400);
    const missing = await request('/applications', 'POST', { jobId: 'missing' });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ data: { resource: 'job' } });
    expect(
      (await request('/applications/missing/status', 'POST', { status: 'applied' })).status,
    ).toBe(404);
    const row = await db.prisma.application.create({
      data: { url: 'https://example.com/status', status: 'saved' },
    });
    expect(
      (await request(`/applications/${row.id}/status`, 'POST', { status: 'applied' })).status,
    ).toBe(200);
    expect(
      (await request(`/applications/${row.id}/status`, 'POST', { status: 'saved' })).status,
    ).toBe(422);
    expect(
      (await request(`/applications/${row.id}/follow-up`, 'PUT', { delayMs: 10000 })).status,
    ).toBe(200);
    expect(
      await (await request(`/applications/${row.id}/follow-up`, 'PUT', { delayMs: null })).json(),
    ).toMatchObject({ followUpAt: null });
    expect((await request(`/applications/${row.id}/follow-up`, 'PUT', { delayMs: 0 })).status).toBe(
      400,
    );
    expect(
      (await request(`/applications/${row.id}/follow-up`, 'PUT', { delayMs: 9007199254740991 }))
        .status,
    ).toBe(400);
    await expect(
      app.get(ApplicationsService).setFollowUp(row.id, 9007199254740991),
    ).rejects.toMatchObject({ name: 'InvalidApplicationInputError' });
    await request(`/applications/${row.id}/status`, 'POST', { status: 'rejected' });
    expect((await request(`/applications/${row.id}/follow-up`, 'PUT', { delayMs: 1 })).status).toBe(
      409,
    );
  });
  it('reports contention and documents paths and errors', async () => {
    const spy = vi
      .spyOn(app.get(ApplicationsService), 'list')
      .mockRejectedValueOnce(new DatabaseBusyError(null));
    try {
      const response = await request('/applications');
      expect(response.status).toBe(503);
      expect(response.headers.get('retry-after')).toBe('1');
    } finally {
      spy.mockRestore();
    }
    const busy = new Prisma.PrismaClientKnownRequestError('busy', {
      code: 'P1008',
      clientVersion: '7.10.1',
      meta: { driverAdapterError: { cause: { originalCode: 'SQLITE_BUSY' } } },
    });
    const find = vi
      .spyOn(app.get(PrismaService).jobOffer, 'findUnique')
      .mockRejectedValueOnce(busy);
    try {
      const response = await request('/applications', 'POST', { jobId: 'link' });
      expect(response.status).toBe(503);
      expect(response.headers.get('retry-after')).toBe('1');
    } finally {
      find.mockRestore();
    }
    const spec = (await (await request('/openapi.json')).json()) as {
      paths: Record<string, Record<string, { responses: Record<string, unknown> }>>;
    };
    for (const [path, method] of [
      ['/applications', 'get'],
      ['/applications', 'post'],
      ['/applications/{id}', 'get'],
      ['/applications/{id}/status', 'post'],
      ['/applications/{id}/notes', 'post'],
      ['/applications/{id}/follow-up', 'put'],
    ]) {
      const responses = spec.paths[path ?? '']?.[method ?? '']?.responses;
      expect(responses).toBeDefined();
      expect(responses?.['503']).toBeDefined();
      expect(responses?.['409']).toBeDefined();
      expect(responses?.['400']).toMatchObject({
        content: {
          'application/json': {
            schema: {
              oneOf: [
                {
                  properties: {
                    data: {
                      properties: {
                        field: { type: 'string' },
                        issues: { type: 'array', items: {} },
                      },
                    },
                  },
                },
                {},
              ],
            },
          },
        },
      });
      expect(responses?.['404']).toMatchObject({
        content: {
          'application/json': {
            schema: {
              oneOf: [
                {
                  properties: {
                    data: { properties: { resource: { enum: ['application', 'job', 'source'] } } },
                  },
                },
                {},
              ],
            },
          },
        },
      });
    }
  });
  it('emits each declared error shape on each applications route', async () => {
    const errors = {
      UNAUTHORIZED: { status: 401, error: () => new ORPCError('UNAUTHORIZED') },
      BAD_REQUEST: {
        status: 400,
        error: () => new InvalidApplicationInputError('note', 'Invalid note'),
      },
      NOT_FOUND: { status: 404, error: () => new ApplicationNotFoundError('missing') },
      CONFLICT: { status: 409, error: () => new DuplicateApplicationError('url', 'existing') },
      UNPROCESSABLE_CONTENT: {
        status: 422,
        error: () => new InvalidStatusTransitionError('applied', 'saved'),
      },
      SERVICE_UNAVAILABLE: { status: 503, error: () => new DatabaseBusyError(null) },
    };
    const service = app.get(ApplicationsService);
    const offers = app.get(JobOfferQueryService);
    const routes = [
      {
        route: contract.applications.list,
        call: () => request('/applications'),
        spy: (error: Error) => vi.spyOn(service, 'list').mockRejectedValueOnce(error),
      },
      {
        route: contract.applications.get,
        call: () => request('/applications/id'),
        spy: (error: Error) => vi.spyOn(service, 'get').mockRejectedValueOnce(error),
      },
      {
        route: contract.applications.apply,
        call: () => request('/applications', 'POST', { jobId: 'link' }),
        spy: (error: Error) => vi.spyOn(offers, 'findById').mockRejectedValueOnce(error),
      },
      {
        route: contract.applications.changeStatus,
        call: () => request('/applications/id/status', 'POST', { status: 'applied' }),
        spy: (error: Error) => vi.spyOn(service, 'changeStatus').mockRejectedValueOnce(error),
      },
      {
        route: contract.applications.addNote,
        call: () => request('/applications/id/notes', 'POST', { text: 'hello' }),
        spy: (error: Error) => vi.spyOn(service, 'addNote').mockRejectedValueOnce(error),
      },
      {
        route: contract.applications.setFollowUp,
        call: () => request('/applications/id/follow-up', 'PUT', { delayMs: 1 }),
        spy: (error: Error) => vi.spyOn(service, 'setFollowUp').mockRejectedValueOnce(error),
      },
    ];
    for (const { route, call, spy } of routes) {
      for (const code of Object.keys(route['~orpc'].errorMap) as (keyof typeof errors)[]) {
        const entry = errors[code];
        const mock = spy(entry.error());
        try {
          await expectDeclaredError(
            await call(),
            code,
            entry.status,
            route['~orpc'].errorMap[code],
          );
        } finally {
          mock.mockRestore();
        }
      }
    }
  });
  it('validates the existing input validation error data against the declared shape', async () => {
    const response = await request('/applications', 'POST', {});
    expect(response.status).toBe(400);
    const body = (await response.json()) as { data?: { issues?: unknown[] }; message?: string };
    expect(body.message).toEqual(expect.any(String));
    expect(Array.isArray(body.data?.issues)).toBe(true);
    expect(body.data?.issues?.length).toBeGreaterThan(0);
    expect(
      contract.applications.apply['~orpc'].errorMap.BAD_REQUEST.data.safeParse(body.data).success,
    ).toBe(true);
  });
  it('stores or rejects the same note text through CLI and REST', async () => {
    const row = await db.prisma.application.create({ data: { url: 'https://example.com/parity' } });
    for (const [text, expected] of [
      ['  hello\r\nworld\ragain\tend  ', 'hello\nworld\nagain\tend'],
      ['\u00a0', null],
      ['a\u001bb', null],
      ['a\u202eb', null],
      ['a\u2028b', null],
    ] as const) {
      const exitCode = await runCli(['note', row.id, text], {
        streams: { out: vi.fn(), err: vi.fn() },
      });
      const response = await request(`/applications/${row.id}/notes`, 'POST', { text });
      expect(exitCode === 0).toBe(expected !== null);
      expect(response.status).toBe(expected === null ? 400 : 201);
      if (text === 'a\u001bb') {
        expect(await response.json()).toMatchObject({
          message: 'The note cannot contain invisible or control characters.',
          data: { field: 'note' },
        });
      }
      if (expected !== null) {
        expect(
          await db.prisma.applicationEvent.count({
            where: { applicationId: row.id, note: expected },
          }),
        ).toBe(2);
      }
    }
  });

  it('guards hosts, origins and write content types including health', async () => {
    const raw = (
      host: string | null,
      options: { origin?: string; method?: string; contentType?: string; body?: string } = {},
    ) =>
      new Promise<{ status: number | undefined; body: string }>((resolve, reject) => {
        const address = new URL(base);
        const req = httpRequest(
          {
            hostname: '127.0.0.1',
            port: address.port,
            path: options.method ? '/api/v1/applications' : '/api/v1/health',
            method: options.method ?? 'GET',
            setHost: false,
            headers: {
              ...(host !== null && { host }),
              ...(options.origin && { origin: options.origin }),
              ...(options.contentType && { 'content-type': options.contentType }),
            },
          },
          (res) => {
            let body = '';
            res.setEncoding('utf8');
            res.on('data', (chunk: string) => {
              body += chunk;
            });
            res.on('end', () => {
              resolve({ status: res.statusCode, body });
            });
          },
        );
        req.on('error', reject);
        req.end(options.body);
      });
    for (const host of [
      'LOCALHOST:3001',
      '127.0.0.1:3001',
      '[::1]:123',
      'api.example.local:99',
      'extra.example.local',
    ])
      expect((await raw(host)).status, host).toBe(200);
    const forbidden = await raw('evil.example');
    expect(forbidden.status).toBe(403);
    expect(JSON.parse(forbidden.body) as unknown).toMatchObject({ code: 'FORBIDDEN' });
    const missingHost = await new Promise<string>((resolve, reject) => {
      const socket = connect(Number(new URL(base).port), '127.0.0.1');
      let response = '';
      socket.setEncoding('utf8');
      socket.on('connect', () => socket.write('GET /api/v1/health HTTP/1.0\r\n\r\n'));
      socket.on('data', (chunk: string) => {
        response += chunk;
      });
      socket.on('end', () => {
        resolve(response);
      });
      socket.on('error', reject);
    });
    expect(missingHost).toMatch(/^HTTP\/1\.1 403/);
    expect(missingHost).toContain('"code":"FORBIDDEN"');
    for (const origin of ['https://evil.example', 'null'])
      expect((await raw('localhost', { origin })).status).toBe(403);
    for (const [host, origin, status] of [
      ['localhost:4321', 'http://localhost:4321', 200],
      ['localhost:4321', 'http://localhost:4322', 403],
      ['localhost', 'http://127.0.0.1', 403],
      ['localhost', 'https://localhost', 200],
      ['x:443', 'https://x', 200],
      ['localhost', 'http://localhost:3000', 200],
      ['localhost', 'https://extra.example.local', 200],
      ['localhost', 'http://EXTRA.example.local:123', 403],
      ['localhost', 'http://extra.example.local', 403],
      ['evil.example', 'http://localhost:3000', 403],
    ] as const)
      expect((await raw(host, { origin })).status).toBe(status);
    const form = await raw('localhost', {
      method: 'POST',
      contentType: 'application/x-www-form-urlencoded',
      body: 'x=1',
    });
    expect(form.status).toBe(415);
    expect(JSON.parse(form.body) as unknown).toMatchObject({ code: 'UNSUPPORTED_MEDIA_TYPE' });
    expect(
      (
        await raw('localhost', {
          method: 'POST',
          contentType: 'application/json; charset=utf-8',
          body: '{"url":"https://example.com/guard"}',
        })
      ).status,
    ).toBe(201);
  });
});
