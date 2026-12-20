import type { INestApplication } from '@nestjs/common';
import { request as httpRequest } from 'node:http';
import { connect } from 'node:net';
import { Test } from '@nestjs/testing';
import { ORPCModule } from '@orpc/nest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { runCli } from '../src/cli/run-cli.js';
import { CoreModule } from '../src/core.module.js';
import { DatabaseBusyError, Prisma, PrismaService } from '../src/database/index.js';
import { ApplicationsModule, ApplicationsService } from '../src/modules/applications/index.js';
import { DiscoveryModule } from '../src/modules/discovery/index.js';
import { HealthModule } from '../src/modules/health/index.js';
import { RestModule } from '../src/rest/rest.module.js';
import { createTestDatabase, type TestDatabase } from './database.js';

describe('applications REST', () => {
  let app: INestApplication;
  let db: TestDatabase;
  let base: string;
  let previous: string | undefined;
  const request = (path: string, method = 'GET', body?: object) =>
    fetch(`${base}${path}`, {
      method,
      ...(body !== undefined && {
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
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
      ['/applications/{id}/contacts', 'post'],
      ['/applications/{id}/contacts/{contactId}', 'patch'],
      ['/applications/{id}/contacts/{contactId}', 'delete'],
      ['/applications/{id}/job-offer', 'post'],
    ]) {
      const responses = spec.paths[path ?? '']?.[method ?? '']?.responses;
      expect(responses).toBeDefined();
      expect(responses?.['503']).toBeDefined();
      expect(responses?.['409']).toBeDefined();
      expect(responses?.['404']).toBeDefined();
    }
    expect(spec.paths['/applications/{id}/contacts']?.post?.responses['201']).toBeDefined();
    expect(
      spec.paths['/applications/{id}/contacts/{contactId}']?.patch?.responses['200'],
    ).toBeDefined();
    const delete204 = spec.paths['/applications/{id}/contacts/{contactId}']?.delete?.responses[
      '204'
    ] as { content?: unknown } | undefined;
    expect(delete204).toBeDefined();
    expect(delete204?.content).toBeUndefined();
    expect(spec.paths['/applications/{id}/job-offer']?.post?.responses['200']).toBeDefined();
    expect(
      JSON.stringify(
        spec.paths['/applications/{id}/contacts/{contactId}']?.patch?.responses['404'],
      ),
    ).toContain('"contact"');
  });

  it('adds, updates, and removes contacts with validation, scoping, contention, and guard', async () => {
    const appA = await db.prisma.application.create({
      data: { url: 'https://example.com/contacts-a', status: 'saved' },
    });
    const appB = await db.prisma.application.create({
      data: { url: 'https://example.com/contacts-b', status: 'saved' },
    });

    const created = await request(`/applications/${appA.id}/contacts`, 'POST', {
      name: 'Ana Pérez',
      role: 'Tech recruiter',
      email: 'ana@example.com',
      linkedinUrl: 'https://www.linkedin.com/in/ana',
    });
    expect(created.status).toBe(201);
    const contactA = (await created.json()) as {
      id: string;
      applicationId: string;
      name: string;
      role: string | null;
      email: string | null;
      linkedinUrl: string | null;
      createdAt: string;
    };
    expect(contactA).toMatchObject({
      applicationId: appA.id,
      name: 'Ana Pérez',
      role: 'Tech recruiter',
      email: 'ana@example.com',
      linkedinUrl: 'https://www.linkedin.com/in/ana',
    });

    const createdB = await request(`/applications/${appB.id}/contacts`, 'POST', {
      name: 'Bruno',
      role: '   ',
    });
    expect(createdB.status).toBe(201);
    const contactB = (await createdB.json()) as { id: string; role: string | null };
    expect(contactB.role).toBeNull();

    // Validation on POST (including control/invisible characters, email, and linkedinUrl protocol)
    for (const body of [
      {},
      { name: '' },
      { name: '   ' },
      { name: null },
      { name: 'Ana\u001b[31m' },
      { name: 'Ana', role: 'Tech\u200bRecruiter' },
      { name: 'Ana', email: 'not-an-email' },
      { name: 'Ana', linkedinUrl: 'javascript:alert(1)' },
    ]) {
      expect((await request(`/applications/${appA.id}/contacts`, 'POST', body)).status).toBe(400);
    }
    const missingAppPost = await request('/applications/missing/contacts', 'POST', { name: 'Ana' });
    expect(missingAppPost.status).toBe(404);
    expect(await missingAppPost.json()).toMatchObject({ data: { resource: 'application' } });

    // PATCH: partial update and clearing optional fields with null / blank
    const patched = await request(`/applications/${appA.id}/contacts/${contactA.id}`, 'PATCH', {
      name: 'Ana M. Pérez',
      role: '   ',
      email: null,
    });
    expect(patched.status).toBe(200);
    expect(await patched.json()).toMatchObject({
      id: contactA.id,
      applicationId: appA.id,
      name: 'Ana M. Pérez',
      role: null,
      email: null,
      linkedinUrl: 'https://www.linkedin.com/in/ana',
    });
    const clearedUrl = await request(`/applications/${appA.id}/contacts/${contactA.id}`, 'PATCH', {
      linkedinUrl: null,
    });
    expect(clearedUrl.status).toBe(200);
    expect(await clearedUrl.json()).toMatchObject({ id: contactA.id, linkedinUrl: null });

    // Validation on PATCH: empty body, empty/blank/null name, unsafe chars, bad email/linkedinUrl
    for (const body of [
      {},
      { name: '' },
      { name: '   ' },
      { name: null },
      { name: 'Ana\u001b[31m' },
      { role: 'Tech\u200bRecruiter' },
      { email: 'not-an-email' },
      { linkedinUrl: 'javascript:alert(1)' },
    ]) {
      expect(
        (await request(`/applications/${appA.id}/contacts/${contactA.id}`, 'PATCH', body)).status,
      ).toBe(400);
    }
    const missingAppPatch = await request(
      `/applications/missing/contacts/${contactA.id}`,
      'PATCH',
      { name: 'Other' },
    );
    expect(missingAppPatch.status).toBe(404);
    expect(await missingAppPatch.json()).toMatchObject({ data: { resource: 'application' } });

    // 404 contact for missing contact AND contact belonging to another application
    for (const contactId of ['missing', contactB.id]) {
      const res = await request(`/applications/${appA.id}/contacts/${contactId}`, 'PATCH', {
        name: 'Hijack',
      });
      expect(res.status).toBe(404);
      expect(await res.json()).toMatchObject({ data: { resource: 'contact' } });
    }
    expect(await db.prisma.contact.findUnique({ where: { id: contactB.id } })).toMatchObject({
      name: 'Bruno',
    });

    // DELETE: 404 application, 404 missing/foreign contact, then 204 with no body
    const missingAppDelete = await request(
      `/applications/missing/contacts/${contactA.id}`,
      'DELETE',
    );
    expect(missingAppDelete.status).toBe(404);
    expect(await missingAppDelete.json()).toMatchObject({ data: { resource: 'application' } });

    for (const contactId of ['missing', contactB.id]) {
      const res = await request(`/applications/${appA.id}/contacts/${contactId}`, 'DELETE');
      expect(res.status).toBe(404);
      expect(await res.json()).toMatchObject({ data: { resource: 'contact' } });
    }
    expect(await db.prisma.contact.findUnique({ where: { id: contactB.id } })).not.toBeNull();

    const deleted = await request(`/applications/${appA.id}/contacts/${contactA.id}`, 'DELETE');
    expect(deleted.status).toBe(204);
    expect(await deleted.text()).toBe('');
    const detail = (await (await request(`/applications/${appA.id}`)).json()) as {
      contacts: unknown[];
    };
    expect(detail.contacts).toEqual([]);

    // Request guard: bodiless DELETE succeeds without Content-Type (checked above),
    // while DELETE carrying a non-JSON body and POST with or without body still require JSON.
    const noContentTypePost = await fetch(`${base}/applications/${appA.id}/contacts`, {
      method: 'POST',
      body: JSON.stringify({ name: 'No CT' }),
    });
    expect(noContentTypePost.status).toBe(415);
    const emptyFormPost = await fetch(`${base}/applications/${appA.id}/contacts`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'content-length': '0' },
    });
    expect(emptyFormPost.status).toBe(415);
    const emptyNoCtPost = await fetch(`${base}/applications/${appA.id}/contacts`, {
      method: 'POST',
      headers: { 'content-length': '0' },
    });
    expect(emptyNoCtPost.status).toBe(415);
    const nonJsonDelete = await fetch(`${base}/applications/${appB.id}/contacts/${contactB.id}`, {
      method: 'DELETE',
      headers: { 'content-type': 'text/plain' },
      body: 'x=1',
    });
    expect(nonJsonDelete.status).toBe(415);

    // Contention (503 + Retry-After) on contact endpoints
    const service = app.get(ApplicationsService);
    for (const [methodName, path, httpMethod, body] of [
      ['addContact', `/applications/${appA.id}/contacts`, 'POST', { name: 'Busy' }],
      [
        'updateContact',
        `/applications/${appB.id}/contacts/${contactB.id}`,
        'PATCH',
        { role: 'Busy' },
      ],
      ['removeContact', `/applications/${appB.id}/contacts/${contactB.id}`, 'DELETE', undefined],
    ] as const) {
      const spy = vi.spyOn(service, methodName).mockRejectedValueOnce(new DatabaseBusyError(null));
      try {
        const response = await request(path, httpMethod, body);
        expect(response.status, methodName).toBe(503);
        expect(response.headers.get('retry-after'), methodName).toBe('1');
      } finally {
        spy.mockRestore();
      }
    }
  });

  it('links a job offer to an application with snapshot fill, conflicts, and contention', async () => {
    await db.prisma.jobOffer.create({
      data: {
        id: 'rest-link-1',
        source: 'getonbrd',
        externalId: 'rest-link-1',
        title: 'Backend Engineer',
        company: 'Acme',
        url: 'https://example.com/rest-link-1',
      },
    });
    await db.prisma.jobOffer.create({
      data: {
        id: 'rest-link-2',
        source: 'getonbrd',
        externalId: 'rest-link-2',
        title: 'Frontend Engineer',
        company: 'Beta',
        url: 'https://example.com/rest-link-2',
      },
    });
    const appA = await db.prisma.application.create({
      data: {
        url: 'https://example.com/bare-link-a',
        title: 'Custom Title',
        status: 'saved',
      },
    });
    const appB = await db.prisma.application.create({
      data: { url: 'https://example.com/bare-link-b', status: 'saved' },
    });

    // Validation
    for (const body of [{}, { jobOfferId: '' }, { jobOfferId: '   ' }]) {
      expect((await request(`/applications/${appA.id}/job-offer`, 'POST', body)).status).toBe(400);
    }

    // 404 application (both when offer exists and when both are missing) and 404 job
    for (const jobOfferId of ['rest-link-1', 'missing-offer']) {
      const missingApp = await request('/applications/missing/job-offer', 'POST', { jobOfferId });
      expect(missingApp.status).toBe(404);
      expect(await missingApp.json()).toMatchObject({ data: { resource: 'application' } });
    }

    const missingJob = await request(`/applications/${appA.id}/job-offer`, 'POST', {
      jobOfferId: 'missing-offer',
    });
    expect(missingJob.status).toBe(404);
    expect(await missingJob.json()).toMatchObject({ data: { resource: 'job' } });

    // Success: fills missing snapshot fields while preserving existing title and url
    const linked = await request(`/applications/${appA.id}/job-offer`, 'POST', {
      jobOfferId: 'rest-link-1',
    });
    expect(linked.status).toBe(200);
    expect(await linked.json()).toMatchObject({
      id: appA.id,
      jobOfferId: 'rest-link-1',
      url: 'https://example.com/bare-link-a',
      title: 'Custom Title',
      company: 'Acme',
      source: 'getonbrd',
    });
    const detail = (await (await request(`/applications/${appA.id}`)).json()) as {
      events: { type: string; jobOfferId: string | null }[];
    };
    expect(detail.events.at(-1)).toMatchObject({
      type: 'job_offer_linked',
      jobOfferId: 'rest-link-1',
    });

    // 404 job even when application is already linked
    const missingJobOnLinked = await request(`/applications/${appA.id}/job-offer`, 'POST', {
      jobOfferId: 'missing-offer',
    });
    expect(missingJobOnLinked.status).toBe(404);
    expect(await missingJobOnLinked.json()).toMatchObject({ data: { resource: 'job' } });

    // 409 already-linked with structured conflict data
    const alreadyLinked = await request(`/applications/${appA.id}/job-offer`, 'POST', {
      jobOfferId: 'rest-link-2',
    });
    expect(alreadyLinked.status).toBe(409);
    expect(await alreadyLinked.json()).toMatchObject({
      data: { reason: 'already-linked', applicationId: appA.id, jobOfferId: 'rest-link-1' },
    });

    // 409 offer-taken with structured conflict data
    const offerTaken = await request(`/applications/${appB.id}/job-offer`, 'POST', {
      jobOfferId: 'rest-link-1',
    });
    expect(offerTaken.status).toBe(409);
    expect(await offerTaken.json()).toMatchObject({
      data: { reason: 'offer-taken', jobOfferId: 'rest-link-1' },
    });

    // Contention (503 + Retry-After) during lookup and during link transaction
    const busy = new Prisma.PrismaClientKnownRequestError('busy', {
      code: 'P1008',
      clientVersion: '7.10.1',
      meta: { driverAdapterError: { cause: { originalCode: 'SQLITE_BUSY' } } },
    });
    const findSpy = vi
      .spyOn(app.get(PrismaService).jobOffer, 'findUnique')
      .mockRejectedValueOnce(busy);
    try {
      const response = await request(`/applications/${appB.id}/job-offer`, 'POST', {
        jobOfferId: 'rest-link-2',
      });
      expect(response.status).toBe(503);
      expect(response.headers.get('retry-after')).toBe('1');
    } finally {
      findSpy.mockRestore();
    }
    const txSpy = vi
      .spyOn(app.get(ApplicationsService), 'linkJobOffer')
      .mockRejectedValueOnce(new DatabaseBusyError(null));
    try {
      const response = await request(`/applications/${appB.id}/job-offer`, 'POST', {
        jobOfferId: 'rest-link-2',
      });
      expect(response.status).toBe(503);
      expect(response.headers.get('retry-after')).toBe('1');
    } finally {
      txSpy.mockRestore();
    }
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
