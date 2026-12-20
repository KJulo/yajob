import process from 'node:process';
import { setTimeout } from 'node:timers';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, cpSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const apiRoot = resolve('apps/api');
const fixture = mkdtempSync(join(tmpdir(), 'yajob-test-'));
process.on('exit', () => rmSync(fixture, { recursive: true, force: true }));
writeFileSync(join(fixture, 'package.json'), '{"type":"module"}');
cpSync('docker/lib', join(fixture, 'lib'), { recursive: true });
for (const script of ['backup', 'restore']) {
  let source = readFileSync(`docker/${script}`, 'utf8')
    .replace(
      '/app/dist/config/database-url.js',
      pathToFileURL(join(apiRoot, 'dist/config/database-url.js')).href,
    )
    .replace(
      '/app/dist/config/paths.js',
      pathToFileURL(join(apiRoot, 'dist/config/paths.js')).href,
    );
  if (script === 'restore')
    source = source.replace(
      "    if (existsSync(path + '-shm'))",
      "    if (process.env.TEST_PAUSE_AFTER_LINK) { process.stderr.write('linked\\n'); await new Promise(() => {}); }\n    if (existsSync(path + '-shm'))",
    );
  writeFileSync(join(fixture, script), source);
}
function database(path, migration) {
  const db = new DatabaseSync(path);
  db.exec(
    'CREATE TABLE JobOffer (id INTEGER); CREATE TABLE _prisma_migrations (migration_name TEXT, finished_at TEXT, rolled_back_at TEXT);',
  );
  if (migration)
    db.prepare('INSERT INTO _prisma_migrations VALUES (?, ?, NULL)').run(migration, 'done');
  db.close();
}
function run(script, path, input) {
  return spawnSync(process.execPath, [join(fixture, script)], {
    input,
    env: { ...process.env, DATABASE_URL: `file:${path}` },
  });
}
test('backup and restore reject empty and newer databases', () => {
  const empty = join(fixture, 'empty.db');
  const emptyDb = new DatabaseSync(empty);
  emptyDb.exec('PRAGMA user_version = 1');
  emptyDb.close();
  assert.match(run('backup', empty).stderr.toString(), /missing YaJob tables/);
  assert.match(
    run('restore', join(fixture, 'target.db'), readFileSync(empty)).stderr.toString(),
    /missing YaJob tables/,
  );
  const newer = join(fixture, 'newer.db');
  database(newer, 'future_migration');
  assert.match(run('backup', newer).stderr.toString(), /future_migration.*upgrade YaJob/);
  assert.match(
    run('restore', join(fixture, 'target.db'), readFileSync(newer)).stderr.toString(),
    /future_migration.*upgrade YaJob/,
  );
});
test('restore creates missing directory', () => {
  const source = join(fixture, 'source.db');
  database(source);
  const target = join(fixture, 'missing', 'db.sqlite');
  const result = run('restore', target, readFileSync(source));
  assert.equal(result.status, 0, result.stderr.toString());
  assert.ok(existsSync(target));
});
test('signal before swap leaves database in place', async () => {
  const target = join(fixture, 'signal.db');
  database(target);
  const original = readFileSync(target);
  const child = spawn(process.execPath, [join(fixture, 'restore')], {
    env: { ...process.env, DATABASE_URL: `file:${target}` },
  });
  child.stdin.write(original.subarray(0, 100));
  await new Promise((r) => setTimeout(r, 200));
  child.kill('SIGTERM');
  const code = await new Promise((r) => child.on('exit', r));
  assert.equal(code, 143);
  assert.deepEqual(readFileSync(target), original);
});
test('killing after link leaves the old database in place', async () => {
  const target = join(fixture, 'swap.db');
  database(target);
  const original = readFileSync(target);
  const child = spawn(process.execPath, [join(fixture, 'restore')], {
    env: { ...process.env, DATABASE_URL: `file:${target}`, TEST_PAUSE_AFTER_LINK: '1' },
  });
  child.stdin.end(original);
  await new Promise((resolve, reject) => {
    child.stderr.on('data', (chunk) => {
      if (chunk.toString().includes('linked')) resolve();
    });
    child.on('exit', () => reject(new Error('restore exited before link')));
  });
  child.kill('SIGKILL');
  await new Promise((r) => child.on('exit', r));
  assert.deepEqual(readFileSync(target), original);
});
