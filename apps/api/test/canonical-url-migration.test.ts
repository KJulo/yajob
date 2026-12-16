import { ConfigService } from '@nestjs/config';
import { expect, it } from 'vitest';
import type { Env } from '../src/config/env.js';
import type { PrismaService } from '../src/database/index.js';
import { canonicalJobUrlKey } from '../src/http/index.js';
import { ApplicationsService } from '../src/modules/applications/index.js';
import { JobOfferQueryService, JobOfferStore } from '../src/modules/discovery/index.js';
import { applyMigrations, createTestDatabase } from './database.js';

it('preserves and finds rows created before the canonical URL migration', async () => {
  const previous = '20261215180000_backfill_follow_up_reminders';
  const db = await createTestDatabase({ stopAfter: previous });
  try {
    await db.prisma.$executeRawUnsafe(
      `INSERT INTO "JobOffer" ("id", "source", "externalId", "url", "title", "company", "updatedAt") VALUES ('old-offer', 'test', 'old', 'https://example.test/jobs/1?utm_x=y', 'Title', 'Company', 0)`,
    );
    await db.prisma.$executeRawUnsafe(
      `INSERT INTO "Application" ("id", "url", "updatedAt") VALUES ('old-app', 'https://example.test/jobs/2?utm_x=y', 0)`,
    );
    await applyMigrations(db.prisma, { startAfter: previous });
    const offer = await db.prisma.jobOffer.findUniqueOrThrow({ where: { id: 'old-offer' } });
    const application = await db.prisma.application.findUniqueOrThrow({ where: { id: 'old-app' } });
    expect(offer.canonicalUrl).toBeNull();
    expect(application.canonicalUrl).toBeNull();
    const prisma = db.prisma as unknown as PrismaService;
    expect(
      await new JobOfferQueryService(prisma, new JobOfferStore(prisma)).findByUrl(
        'https://example.test/jobs/1',
      ),
    ).toMatchObject({ id: 'old-offer' });
    expect(
      await db.prisma.jobOffer.findUniqueOrThrow({ where: { id: 'old-offer' } }),
    ).toMatchObject({
      canonicalUrl: canonicalJobUrlKey('https://example.test/jobs/1'),
      updatedAt: new Date(0),
    });
    const config = { get: () => 7 } as unknown as ConfigService<Env, true>;
    const service = new ApplicationsService(prisma, config);
    await service.apply({ url: 'https://example.test/jobs/3', status: 'saved' });
    expect(
      (await db.prisma.application.findUniqueOrThrow({ where: { id: 'old-app' } })).canonicalUrl,
    ).toBe(canonicalJobUrlKey('https://example.test/jobs/2'));
  } finally {
    await db.cleanup();
  }
});
