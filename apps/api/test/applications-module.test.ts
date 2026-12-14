import { Test } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CoreModule } from '../src/core.module.js';
import { ApplicationsService } from '../src/modules/applications/index.js';
import { createTestDatabase, type TestDatabase } from './database.js';

// The applications module wired into the app: `CoreModule` provides `ApplicationsService` with the
// shared database. Built here instead of importing `AppModule`, which reads `DATABASE_URL` when it
// is imported.
describe('ApplicationsModule', () => {
  let db: TestDatabase;

  beforeEach(async () => {
    db = await createTestDatabase();
    vi.stubEnv('DATABASE_URL', db.url);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await db.cleanup();
  });

  it('provides ApplicationsService on the configured database', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [CoreModule.forRoot({ logDestination: 'stderr' })],
    }).compile();
    await moduleRef.init();
    try {
      const applications = moduleRef.get(ApplicationsService);
      const { id } = await applications.create({ url: 'https://example.com/a' });

      expect(await db.prisma.application.count({ where: { id } })).toBe(1);
    } finally {
      await moduleRef.close();
    }
  });
});
