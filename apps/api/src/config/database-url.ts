import { isAbsolute, resolve } from 'node:path';

/** Default `DATABASE_URL`: a SQLite file under `apps/api/data/`, ignored by Git. */
export const DEFAULT_DATABASE_URL = 'file:./data/yajob.db';

const IN_MEMORY = ':memory:';

/**
 * Returns what is wrong with a SQLite `DATABASE_URL`, or `null` when it is valid. Shared by the
 * environment validation and `resolveSqlitePath`, so both reject the same URLs.
 */
export function sqliteUrlProblem(databaseUrl: string): string | null {
  if (!databaseUrl.startsWith('file:')) {
    return 'Must be a SQLite URL such as file:./data/yajob.db';
  }
  const path = databaseUrl.slice('file:'.length);
  if (path.trim() === '') {
    return 'Must include a file path after "file:", such as file:./data/yajob.db';
  }
  if (path.includes('?')) {
    // better-sqlite3 opens the path as is, so `?connection_limit=1` would become part of the name.
    return 'Must not contain query parameters ("?..."): SQLite options are not read from the URL';
  }
  return null;
}

/**
 * Turns a SQLite `DATABASE_URL` (`file:<path>`) into the path to open. A relative path is resolved
 * against `baseDir` (the API package root), not the working directory, so the API, the seed and the
 * Prisma CLI always open the same file. `file::memory:` opens an in-memory database.
 */
export function resolveSqlitePath(databaseUrl: string, baseDir: string): string {
  const problem = sqliteUrlProblem(databaseUrl);
  if (problem !== null) {
    throw new Error(`Invalid DATABASE_URL "${databaseUrl}": ${problem}`);
  }
  const path = databaseUrl.slice('file:'.length);
  if (path === IN_MEMORY || isAbsolute(path)) {
    return path;
  }
  return resolve(baseDir, path);
}

export function isInMemorySqlitePath(path: string): boolean {
  return path === IN_MEMORY;
}
