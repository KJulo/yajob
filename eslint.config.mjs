import eslint from '@eslint/js';
import prettier from 'eslint-config-prettier/flat';
import boundaries from 'eslint-plugin-boundaries';
import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';

export default defineConfig(
  globalIgnores(['**/dist/', '**/.next/', '**/coverage/', 'apps/api/src/generated/']),
  eslint.configs.recommended,
  tseslint.configs.strictTypeChecked,
  tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: {
          // Tooling files outside any package's `src`, typed by a dedicated tsconfig.
          allowDefaultProject: ['apps/api/prisma.config.ts'],
          defaultProject: 'apps/api/tsconfig.tools.json',
        },
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    files: ['**/*.{js,mjs,cjs}'],
    extends: [tseslint.configs.disableTypeChecked],
  },
  {
    files: ['apps/api/**/*.ts'],
    rules: {
      // NestJS modules are empty classes configured by their decorator.
      '@typescript-eslint/no-extraneous-class': ['error', { allowWithDecorator: true }],
      // NestJS declares its option bags (e.g. `NestApplicationOptions`) as classes that are
      // meant to be passed as plain object literals.
      '@typescript-eslint/no-unsafe-class-instance-assignment': 'off',
    },
  },
  {
    // Modular monolith boundaries: code outside a module (another module or the app core) may
    // only import its public API (`src/modules/<name>/index.ts`), never its internals. Files
    // inside a module import each other freely. Modules never import the composition root.
    files: ['apps/api/src/**/*.ts'],
    plugins: { boundaries },
    settings: {
      'import/resolver': {
        typescript: { project: 'apps/api/tsconfig.json' },
      },
      'boundaries/elements': [
        { type: 'module', pattern: 'apps/api/src/modules/*', capture: ['name'] },
        // Shared database infrastructure, and the Prisma client generated into src.
        { type: 'database', pattern: 'apps/api/src/database' },
        { type: 'generated', pattern: 'apps/api/src/generated' },
        // Shared outbound HTTP client used by the job source providers.
        { type: 'http', pattern: 'apps/api/src/http' },
        // The `yajob` CLI: its bootstrap and its commands, which use the modules' public APIs.
        { type: 'cli', pattern: 'apps/api/src/cli' },
        { type: 'rest', pattern: 'apps/api/src/rest' },
        // Everything else in src (bootstrap, root module, config, logging).
        { type: 'core', pattern: 'apps/api/src' },
      ],
    },
    rules: {
      'boundaries/dependencies': [
        'error',
        {
          default: 'allow',
          policies: [
            {
              disallow: { to: { element: { type: 'module', fileInternalPath: '!index.ts' } } },
              message:
                'Import the "{{ to.element.captured.name }}" module through its public API (modules/{{ to.element.captured.name }}/index.ts), not its internals.',
            },
            {
              // The composition root wires the modules together; a module importing it would
              // create a cycle and couple the module to the whole app.
              from: { element: { type: 'module' } },
              disallow: {
                to: [
                  {
                    element: {
                      type: 'core',
                      fileInternalPath: ['app.module.ts', 'core.module.ts', 'main.ts', 'cli.ts'],
                    },
                  },
                  { element: { type: 'cli' } },
                  { element: { type: 'rest' } },
                ],
              },
              message:
                'Modules must not import the composition roots (src/app.module.ts, src/core.module.ts, src/main.ts, src/cli.ts), the CLI (src/cli), or the REST transport (src/rest).',
            },
            {
              disallow: { to: { element: { type: 'database', fileInternalPath: '!index.ts' } } },
              message:
                'Import the database layer through src/database/index.ts, not its internals.',
            },
            {
              disallow: { to: { element: { type: 'http', fileInternalPath: '!index.ts' } } },
              message: 'Import the HTTP client through src/http/index.ts, not its internals.',
            },
            {
              // Only the database layer touches the generated Prisma client; everything else
              // gets the client, model types and enums from src/database/index.ts.
              disallow: { to: { element: { type: 'generated' } } },
              message:
                'Import Prisma (client, model types, enums) from src/database/index.ts, not from src/generated.',
            },
            {
              from: { element: { type: 'database' } },
              allow: { to: { element: { type: 'generated' } } },
            },
          ],
        },
      ],
    },
  },
  prettier,
);
