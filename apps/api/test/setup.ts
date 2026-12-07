// Nest reads decorator metadata through the Reflect API; `main.ts` loads this polyfill in production.
import 'reflect-metadata';

import { type Env, envSchema } from '../src/config/env.js';

// Tests never inherit the shell's settings (`PORT=invalid pnpm test` must still pass). Every
// variable the API reads is removed, so its default applies, and then the values below are set.
// `NODE_ENV=test` also makes the config module ignore `apps/api/.env` (see `app.module.ts`).
// A variable whose default would touch real data must get an explicit test value here: tests use
// their own database, never the development one. `DATABASE_URL` defaults to an empty in-memory
// database; a test that needs tables creates its own with `test/database.ts`.
const TEST_ENV = {
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  DATABASE_URL: 'file::memory:',
} satisfies Partial<Record<keyof Env, string>>;

for (const name of Object.keys(envSchema.shape)) {
  // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- `process.env` is a dictionary.
  delete process.env[name];
}
Object.assign(process.env, TEST_ENV);
