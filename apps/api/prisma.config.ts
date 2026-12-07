// Prisma CLI configuration (migrate, generate, seed). The API itself does not read this file.
import { join } from 'node:path';

import { defineConfig } from 'prisma/config';

import { DEFAULT_DATABASE_URL, resolveSqlitePath } from './src/config/database-url.js';

const apiRoot = import.meta.dirname;

// Same source and precedence as the API: the process environment wins over `apps/api/.env`.
try {
  process.loadEnvFile(join(apiRoot, '.env'));
} catch {
  // No `.env` file: rely on the process environment and the defaults.
}

const databaseUrl = process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL;

export default defineConfig({
  schema: join(apiRoot, 'prisma', 'schema.prisma'),
  migrations: {
    path: join(apiRoot, 'prisma', 'migrations'),
    // Compiled by `pnpm build`; `pnpm db:seed` builds first. Absolute, so `prisma db seed` works
    // from any directory (e.g. `--config apps/api/prisma.config.ts` from the repository root).
    // Prisma splits the command on spaces without a shell, so spaces in the path are escaped.
    seed: `node ${join(apiRoot, 'dist', 'database', 'seed.js').replaceAll(' ', '\\ ')}`,
  },
  datasource: {
    // Absolute path, so the CLI opens the same file as the API wherever it is run from.
    url: `file:${resolveSqlitePath(databaseUrl, apiRoot)}`,
  },
});
