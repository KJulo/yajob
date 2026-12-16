import { fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { ConfigService } from '@nestjs/config';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Env } from '../src/config/env.js';
import type { PrismaService } from '../src/database/index.js';
import { ApplicationsService } from '../src/modules/applications/index.js';
import { createTestDatabase, type TestDatabase } from './database.js';

describe('atomic apply across SQLite connections', () => {
  let db: TestDatabase;
  let service: ApplicationsService;
  let child: ChildProcess | undefined;
  beforeEach(async () => {
    db = await createTestDatabase();
    service = new ApplicationsService(
      db.prisma as unknown as PrismaService,
      { get: () => 7 } as unknown as ConfigService<Env, true>,
    );
  });
  afterEach(async () => {
    child?.kill();
    await db.cleanup();
  });
  function start(env: Record<string, string>): ChildProcess {
    child = fork(new URL('./atomic-worker.ts', import.meta.url), [], {
      execPath: process.execPath,
      execArgv: ['--import', 'tsx'],
      env: { ...process.env, ATOMIC_URL: db.url, ...env },
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    });
    return child;
  }
  it.each([false, true])(
    'serializes concurrent applies (offer: %s)',
    async (withOffer) => {
      const url = 'https://example.com/job';
      if (withOffer)
        await db.prisma.jobOffer.create({
          data: { id: 'offer', url, source: 'board', externalId: '1', title: 'Dev', company: 'Co' },
        });
      const input = {
        url,
        status: 'applied' as const,
        ...(withOffer && { offer: { jobOfferId: 'offer' } }),
      };
      const worker = start({ ATOMIC_INPUT: JSON.stringify(input) });
      await once(worker, 'message');
      const response = once(worker, 'message').then(([message]) => {
        const value = message as { result?: unknown; error?: { name: string; reason: string } };
        if (value.error) throw Object.assign(new Error(value.error.name), value.error);
        return value.result;
      });
      worker.send('go');
      const results = await Promise.allSettled([service.apply(input), response]);
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      expect(results.filter((result) => result.status === 'rejected')).toMatchObject([
        { reason: { name: 'DuplicateApplicationError', reason: withOffer ? 'offer' : 'url' } },
      ]);
      expect(await db.prisma.application.count()).toBe(1);
    },
    10000,
  );
  it('observes a withdrawal committed while waiting for the write lock', async () => {
    const url = 'https://example.com/job';
    const app = await service.create({ url, status: 'applied' });
    await db.prisma.jobOffer.create({
      data: { id: 'offer', url, source: 'board', externalId: '1', title: 'Dev', company: 'Co' },
    });
    const worker = start({ ATOMIC_MODE: 'lock', ATOMIC_ID: app.id });
    await once(worker, 'message');
    const result = await service.apply({ url, offer: { jobOfferId: 'offer' }, status: 'applied' });
    expect(result).toMatchObject({ kind: 'created', application: { jobOfferId: 'offer' } });
    expect(await db.prisma.application.findUnique({ where: { id: app.id } })).toMatchObject({
      status: 'withdrawn',
      jobOfferId: null,
    });
  }, 10000);
  it.each(['apply', 'withdraw'])(
    'rechecks candidates after a concurrent %s commits',
    async (mode) => {
      const url = 'https://example.com/job';
      const offer = { id: 'offer', url, source: 'board', title: 'Dev', company: 'Co' };
      await db.prisma.jobOffer.create({ data: { ...offer, externalId: '1' } });
      const app = await service.create({ url, status: 'applied' });
      const candidates = await service.unlinkedUrlKeys();
      const worker = start(
        mode === 'apply'
          ? {
              ATOMIC_INPUT: JSON.stringify({
                url,
                status: 'applied',
                offer: { jobOfferId: offer.id },
              }),
            }
          : { ATOMIC_MODE: 'withdraw', ATOMIC_ID: app.id },
      );
      await once(worker, 'message');
      const response = once(worker, 'message');
      worker.send('go');
      const [message] = (await response) as [unknown];
      expect(message).not.toHaveProperty('error');
      expect(
        await service.linkByUrl(candidates.map((row) => ({ applicationId: row.id, offer }))),
      ).toMatchObject([{ outcome: mode === 'apply' ? 'offer-taken' : 'application-changed' }]);
      const row = await db.prisma.application.findUniqueOrThrow({ where: { id: app.id } });
      expect(row.jobOfferId).toBe(mode === 'apply' ? offer.id : null);
      expect(await db.prisma.application.count()).toBe(1);
    },
    10000,
  );
});
