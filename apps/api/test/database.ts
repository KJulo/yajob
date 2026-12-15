// Dedicated SQLite databases for tests: a temporary file with every migration applied. Tests never
// open the development database.
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createSqliteAdapter } from '../src/database/sqlite-adapter.js';
import { PrismaClient } from '../src/generated/prisma/client.js';

const MIGRATIONS_DIR = join(import.meta.dirname, '..', 'prisma', 'migrations');

// Matches the table created by Prisma's SQLite schema engine (`prisma migrate deploy`).
const CREATE_PRISMA_MIGRATIONS_TABLE = `
CREATE TABLE IF NOT EXISTS "_prisma_migrations" (
    "id"                    TEXT PRIMARY KEY NOT NULL,
    "checksum"              TEXT NOT NULL,
    "finished_at"           DATETIME,
    "migration_name"        TEXT NOT NULL,
    "logs"                  TEXT,
    "rolled_back_at"        DATETIME,
    "started_at"            DATETIME NOT NULL DEFAULT current_timestamp,
    "applied_steps_count"   INTEGER UNSIGNED NOT NULL DEFAULT 0
)
`;

export interface ApplyMigrationsOptions {
  /** Start after this migration directory name (exclusive). */
  readonly startAfter?: string;
  /** Stop after applying this migration directory name (inclusive). */
  readonly stopAfter?: string;
}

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

/**
 * Applies migrations, in order, through `prisma`, recording each finished migration in
 * `_prisma_migrations` using the Prisma SQLite schema engine's format (epoch milliseconds).
 * Use it on a client connected to an empty database, such as the app's `PrismaService` when
 * `DATABASE_URL=file::memory:` (the test default): the in-memory database lives as long as that
 * client's connection.
 */
export async function applyMigrations(
  prisma: Pick<PrismaClient, '$executeRawUnsafe'>,
  options: ApplyMigrationsOptions = {},
): Promise<void> {
  await prisma.$executeRawUnsafe(CREATE_PRISMA_MIGRATIONS_TABLE);
  const allMigrations = (await readdir(MIGRATIONS_DIR, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  let startIndex = 0;
  if (options.startAfter !== undefined) {
    const idx = allMigrations.indexOf(options.startAfter);
    if (idx === -1) throw new Error(`Unknown startAfter migration: ${options.startAfter}`);
    startIndex = idx + 1;
  }
  let endIndex = allMigrations.length;
  if (options.stopAfter !== undefined) {
    const idx = allMigrations.indexOf(options.stopAfter);
    if (idx === -1) throw new Error(`Unknown stopAfter migration: ${options.stopAfter}`);
    endIndex = idx + 1;
  }
  for (const migration of allMigrations.slice(startIndex, endIndex)) {
    const startedAt = Date.now();
    const script = await readFile(join(MIGRATIONS_DIR, migration, 'migration.sql'), 'utf8');
    const statements = splitStatements(script);
    for (const statement of statements) {
      await prisma.$executeRawUnsafe(statement);
    }
    const finishedAt = Date.now();
    const checksum = createHash('sha256').update(script).digest('hex');
    await prisma.$executeRawUnsafe(
      `INSERT INTO "_prisma_migrations" ("id", "checksum", "finished_at", "migration_name", "started_at", "applied_steps_count") VALUES (?, ?, ?, ?, ?, ?)`,
      randomUUID(),
      checksum,
      finishedAt,
      migration,
      startedAt,
      statements.length,
    );
  }
}

/** Creates an empty database in a temporary directory and applies the migrations, in order. */
export async function createTestDatabase(options?: ApplyMigrationsOptions): Promise<TestDatabase> {
  const dir = await mkdtemp(join(tmpdir(), 'yajob-test-'));
  // A nested path also checks that the adapter creates missing directories.
  const url = `file:${join(dir, 'nested', 'test.db')}`;
  const prisma = new PrismaClient({ adapter: createSqliteAdapter(url) });
  await applyMigrations(prisma, options);

  return {
    url,
    prisma,
    cleanup: async () => {
      await prisma.$disconnect();
      await rm(dir, { recursive: true, force: true });
    },
  };
}
