import { cpSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

function packageDir(name, from) {
  return dirname(createRequire(join(from, 'package.json')).resolve(`${name}/package.json`));
}

function dependencyDirs(root) {
  const prisma = packageDir('prisma', root);
  const adapter = dirname(
    createRequire(join(root, 'package.json')).resolve('@prisma/adapter-better-sqlite3'),
  );
  return {
    engines: packageDir('@prisma/engines', prisma),
    sqlite: packageDir('better-sqlite3', adapter),
  };
}

const source = dependencyDirs('/workspace/apps/api');
const destination = dependencyDirs('/deploy');
cpSync(join(source.sqlite, 'build'), join(destination.sqlite, 'build'), { recursive: true });
const engines = readdirSync(source.engines).filter((name) => name.startsWith('schema-engine-'));
if (engines.length !== 1) throw new Error(`Expected one schema engine, found ${engines.length}`);
cpSync(join(source.engines, engines[0]), join(destination.engines, engines[0]));
