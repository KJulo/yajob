import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

export default defineConfig({
  // NestJS relies on legacy decorators and on the constructor types that TypeScript emits as
  // decorator metadata. Vite compiles TypeScript with Oxc, which can emit both; this mirrors
  // `experimentalDecorators` and `emitDecoratorMetadata` in `tsconfig.json`.
  // `test/decorator-metadata.test.ts` fails if this ever stops working.
  oxc: { decorator: { legacy: true, emitDecoratorMetadata: true } },
  resolve: {
    // Use the shared package's sources, so the tests do not need a prior `pnpm build`.
    alias: [
      {
        find: /^@yajob\/shared$/,
        replacement: fileURLToPath(new URL('../../packages/shared/src/index.ts', import.meta.url)),
      },
    ],
  },
  test: {
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    // `NODE_ENV=test` also makes the config module ignore `apps/api/.env` (see `app.module.ts`),
    // so a developer's local settings never leak into the tests.
    env: { NODE_ENV: 'test', LOG_LEVEL: 'silent' },
    setupFiles: ['test/setup.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts'],
      reporter: ['text', 'html', 'lcov'],
    },
  },
});
