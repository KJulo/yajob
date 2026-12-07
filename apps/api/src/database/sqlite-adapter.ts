import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

import { PrismaBetterSqlite3 } from '@prisma/adapter-better-sqlite3';

import { API_ROOT } from '../config/paths.js';
import { isInMemorySqlitePath, resolveSqlitePath } from '../config/database-url.js';

/**
 * Prisma 7 driver adapter for a SQLite `DATABASE_URL`. Relative paths resolve against `apps/api`,
 * and the database file's directory is created when missing so a fresh clone runs without setup.
 */
export function createSqliteAdapter(databaseUrl: string): PrismaBetterSqlite3 {
  const path = resolveSqlitePath(databaseUrl, API_ROOT);
  if (!isInMemorySqlitePath(path)) {
    mkdirSync(dirname(path), { recursive: true });
  }
  return new PrismaBetterSqlite3({ url: path });
}
