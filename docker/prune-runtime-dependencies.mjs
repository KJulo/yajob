import { globSync, rmSync } from 'node:fs';

const root = '/deploy/node_modules/.pnpm';
const entries = [
  'react@*/node_modules/react',
  'react-dom@*/node_modules/react-dom',
  '@radix-ui+*/node_modules/@radix-ui/*',
  '@visx+*/node_modules/@visx/*',
  'd3-*@*/node_modules/d3-*',
  'elkjs@*/node_modules/elkjs',
  '@electric-sql+*/node_modules/@electric-sql/*',
  'mysql2@*/node_modules/mysql2',
  'postgres@*/node_modules/postgres',
  '@types+*/node_modules/@types/*',
  '@prisma+studio-core@*/node_modules/@prisma/studio-core/dist/ui',
  '@prisma+studio-core@*/node_modules/@prisma/studio-core/dist/metafile-*.json',
  '@prisma+dev@*/node_modules/@prisma/dev/dist/runtime-assets',
  'prisma@*/node_modules/prisma/build/studio.*',
  'prisma@*/node_modules/prisma/build/query_compiler_*',
  ...['postgresql', 'mysql', 'cockroachdb', 'sqlserver'].map(
    (provider) =>
      `@prisma+client@*/node_modules/@prisma/client/runtime/query_compiler_*.${provider}.*`,
  ),
];

for (const entry of entries) {
  const matches = globSync(entry, { cwd: root });
  if (matches.length === 0) throw new Error(`No runtime dependencies matched: ${entry}`);
  for (const match of matches) rmSync(`${root}/${match}`, { recursive: true, force: true });
}
