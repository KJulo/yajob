import { createRequire } from 'node:module';

import { ConfigService } from '@nestjs/config';
import { PrismaBetterSqlite3 } from '@prisma/adapter-better-sqlite3';
import { describe, expect, it } from 'vitest';

import type { Env } from '../src/config/env.js';
import {
  DatabaseBusyError,
  isDatabaseContention,
  Prisma,
  type PrismaService,
} from '../src/database/index.js';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { ApplicationsService } from '../src/modules/applications/index.js';
import { createTestDatabase } from './database.js';

// Resolve the same better-sqlite3 dependency used by the Prisma adapter.
const adapterRequire = createRequire(import.meta.resolve('@prisma/adapter-better-sqlite3'));
const Database = adapterRequire('better-sqlite3') as new (path: string) => {
  exec(sql: string): void;
  close(): void;
};

describe('SQLite write contention', () => {
  it('wraps the real Prisma adapter error when another connection holds the write lock', async () => {
    const db = await createTestDatabase();
    const lock = new Database(db.url.slice('file:'.length));
    const client = new PrismaClient({
      adapter: new PrismaBetterSqlite3({ url: db.url, timeout: 100 }),
    });
    try {
      lock.exec('BEGIN IMMEDIATE');
      const service = new ApplicationsService(
        client as unknown as PrismaService,
        { get: () => 7 } as unknown as ConfigService<Env, true>,
      );
      const error: unknown = await service
        .create({ url: 'https://example.com' })
        .catch((failure: unknown) => failure);
      expect(error).toBeInstanceOf(DatabaseBusyError);
      const original = (error as DatabaseBusyError).cause;
      expect(original).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
      expect(isDatabaseContention(original)).toBe(true);
      expect(original).toMatchObject({
        code: 'P1008',
        meta: {
          driverAdapterError: {
            cause: {
              kind: 'SocketTimeout',
              originalCode: 'SQLITE_BUSY',
              originalMessage: 'database is locked',
            },
          },
        },
      });
    } finally {
      lock.exec('ROLLBACK');
      lock.close();
      await client.$disconnect();
      await db.cleanup();
    }
  });
});
