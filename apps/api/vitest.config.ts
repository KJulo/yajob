import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

export default defineConfig({
  // NestJS relies on legacy decorators and on the constructor types that TypeScript emits as
  // decorator metadata. Vite compiles TypeScript with Oxc, configured here like
  // `experimentalDecorators` and `emitDecoratorMetadata` in `tsconfig.json`. Oxc's metadata is only
  // partially supported: it has no type information, so it cannot always infer a type the way
  // `tsc` does (https://vite.dev/guide/features#emitdecoratormetadata). Injecting classes, as Nest
  // providers do, works and `test/decorator-metadata.test.ts` guards it. If a provider's
  // dependency ever resolves wrongly in tests, use an explicit `@Inject()` or switch the transform
  // to `unplugin-swc`.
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
    // Polyfills `Reflect` metadata and gives the tests an isolated environment (see the file).
    setupFiles: ['test/setup.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      // The generated Prisma client is not our code.
      exclude: ['src/**/*.test.ts', 'src/generated/**'],
      reporter: ['text', 'html', 'lcov'],
    },
  },
});
