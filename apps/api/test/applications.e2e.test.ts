import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ORPCModule } from '@orpc/nest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CoreModule } from '../src/core.module.js';
import { DatabaseBusyError } from '../src/database/index.js';
import { ApplicationsModule, ApplicationsService } from '../src/modules/applications/index.js';
import { DiscoveryModule } from '../src/modules/discovery/index.js';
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
        CoreModule.forRoot({ logDestination: 'stdout' }),
        ORPCModule.forRoot({}),
        DiscoveryModule,
        ApplicationsModule,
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
    }
  });
});
