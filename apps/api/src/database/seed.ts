// Seeds the database with example data: `pnpm db:seed` (or `prisma db seed`).
// Standalone script: it reads DATABASE_URL like the API does, without booting Nest.
import { validateEnv } from '../config/env.js';
import { ENV_FILE_PATH } from '../config/paths.js';
import { PrismaClient } from '../generated/prisma/client.js';
import { seedExampleSearchProfile } from './example-profile.js';
import { seedRefusalReason } from './seed-guard.js';
import { createSqliteAdapter } from './sqlite-adapter.js';

async function seed(): Promise<void> {
  // Same precedence as the API: the process environment wins over `apps/api/.env`.
  try {
    process.loadEnvFile(ENV_FILE_PATH);
  } catch {
    // No `.env` file: rely on the process environment and the defaults.
  }
  const env = validateEnv(process.env);
  const refusal = seedRefusalReason(env.NODE_ENV, process.env);
  if (refusal !== null) {
    process.stderr.write(`${refusal}\n`);
    process.exitCode = 1;
    return;
  }
  const prisma = new PrismaClient({ adapter: createSqliteAdapter(env.DATABASE_URL) });
  try {
    const profile = await seedExampleSearchProfile(prisma);
    process.stdout.write(
      profile.created
        ? `Created search profile "${profile.name}" (${profile.id})\n`
        : `Search profile "${profile.name}" (${profile.id}) already exists, left unchanged\n`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

seed().catch((error: unknown) => {
  process.stderr.write(
    `Seed failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
  );
  process.exitCode = 1;
});
