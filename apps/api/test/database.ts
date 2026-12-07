// Dedicated SQLite databases for tests: a temporary file with every migration applied. Tests never
// open the development database.
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createSqliteAdapter } from '../src/database/sqlite-adapter.js';
import { PrismaClient } from '../src/generated/prisma/client.js';

const MIGRATIONS_DIR = join(import.meta.dirname, '..', 'prisma', 'migrations');

export interface TestDatabase {
  /** `DATABASE_URL` of the database (`file:<absolute path>`). */
  readonly url: string;
  /** A client connected to it, disconnected by `cleanup`. */
  readonly prisma: PrismaClient;
  /** Disconnects the client and deletes the database. */
  cleanup(): Promise<void>;
}

/** Splits a migration script into statements (Prisma's migrations hold no `;` inside literals). */
function splitStatements(script: string): string[] {
  return script
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('--'))
    .join('\n')
    .split(';')
    .map((statement) => statement.trim())
    .filter((statement) => statement !== '');
}

/** Creates an empty database in a temporary directory and applies the migrations, in order. */
export async function createTestDatabase(): Promise<TestDatabase> {
  const dir = await mkdtemp(join(tmpdir(), 'yajob-test-'));
  // A nested path also checks that the adapter creates missing directories.
  const url = `file:${join(dir, 'nested', 'test.db')}`;
  const prisma = new PrismaClient({ adapter: createSqliteAdapter(url) });

  const migrations = (await readdir(MIGRATIONS_DIR, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  for (const migration of migrations) {
    const script = await readFile(join(MIGRATIONS_DIR, migration, 'migration.sql'), 'utf8');
    for (const statement of splitStatements(script)) {
      await prisma.$executeRawUnsafe(statement);
    }
  }

  return {
    url,
    prisma,
    cleanup: async () => {
      await prisma.$disconnect();
      await rm(dir, { recursive: true, force: true });
    },
  };
}
