import { isAbsolute, resolve } from 'node:path';

/** Default `DATABASE_URL`: a SQLite file under `apps/api/data/`, ignored by Git. */
export const DEFAULT_DATABASE_URL = 'file:./data/yajob.db';

const IN_MEMORY = ':memory:';

/**
 * Turns a SQLite `DATABASE_URL` (`file:<path>`) into the path to open. A relative path is resolved
 * against `baseDir` (the API package root), not the working directory, so the API, the seed and the
 * Prisma CLI always open the same file. `file::memory:` opens an in-memory database.
 */
export function resolveSqlitePath(databaseUrl: string, baseDir: string): string {
  if (!databaseUrl.startsWith('file:')) {
    throw new Error(
      `DATABASE_URL must be a SQLite URL starting with "file:", got "${databaseUrl}"`,
    );
  }
  const path = databaseUrl.slice('file:'.length);
  if (path === '') {
    throw new Error('DATABASE_URL must include a file path after "file:"');
  }
  if (path === IN_MEMORY || isAbsolute(path)) {
    return path;
  }
  return resolve(baseDir, path);
}

export function isInMemorySqlitePath(path: string): boolean {
  return path === IN_MEMORY;
}
