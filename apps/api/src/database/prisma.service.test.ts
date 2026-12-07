import { rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestDatabase, type TestDatabase } from '../../test/database.js';
import { validateEnv } from '../config/env.js';
import { DatabaseModule, PrismaService } from './index.js';

/** The database module with the real, validated configuration (read from `process.env`). */
function compileDatabaseModule() {
  return Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, validate: validateEnv }),
      DatabaseModule,
    ],
  }).compile();
}

describe('PrismaService', () => {
  let database: TestDatabase;

  beforeEach(async () => {
    database = await createTestDatabase();
    vi.stubEnv('DATABASE_URL', database.url);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await database.cleanup();
  });

  it('connects on init and disconnects on close', async () => {
    const moduleRef = await compileDatabaseModule();
    const prisma = moduleRef.get(PrismaService);
    const connect = vi.spyOn(prisma, '$connect');
    const disconnect = vi.spyOn(prisma, '$disconnect');

    await moduleRef.init();
    expect(connect).toHaveBeenCalledOnce();
    expect(disconnect).not.toHaveBeenCalled();

    await moduleRef.close();
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it('opens the database from DATABASE_URL', async () => {
    await database.prisma.searchProfile.create({
      data: { name: 'Backend', includeKeywords: ['Node.js'], excludeKeywords: [], workModes: [] },
    });
    const moduleRef = await compileDatabaseModule();
    await moduleRef.init();

    try {
      const names = await moduleRef.get(PrismaService).searchProfile.findMany({
        select: { name: true },
      });
      expect(names).toEqual([{ name: 'Backend' }]);
    } finally {
      await moduleRef.close();
    }
  });

  it('fails when the database cannot be created', async () => {
    // A regular file where the database directory should be.
    const file = join(tmpdir(), `yajob-test-not-a-dir-${String(process.pid)}`);
    await writeFile(file, '');
    vi.stubEnv('DATABASE_URL', `file:${join(file, 'yajob.db')}`);

    try {
      await expect(compileDatabaseModule()).rejects.toThrow(/EEXIST|ENOTDIR/);
    } finally {
      await rm(file, { force: true });
    }
  });
});
