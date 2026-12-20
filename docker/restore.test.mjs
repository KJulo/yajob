import process from 'node:process';
import { Buffer } from 'node:buffer';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
  cpSync,
  existsSync,
  rmSync,
  readdirSync,
} from 'node:fs';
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
  if (script === 'restore') {
    source = source.replace(
      "import { randomBytes } from 'node:crypto';",
      "import { randomBytes } from 'node:crypto';\nimport { writeFileSync } from 'node:fs';",
    );
    source = source
      .replace(
        '      await new Promise((resolve) => setImmediate(resolve));',
        "      if (process.env.TEST_CREATE_SIDECARS) { writeFileSync(path + '-journal', 'journal'); writeFileSync(path + '-shm', 'shm'); }\n      await new Promise((resolve) => setImmediate(resolve));",
      )
      .replace(
        '    for await (const chunk of process.stdin) await file.writeFile(chunk);',
        "    if (process.env.TEST_READY) process.stderr.write('ready\\n');\n    for await (const chunk of process.stdin) await file.writeFile(chunk);",
      )
      .replace(
        '      for (const suffix of sidecarSuffixes) {',
        "      if (process.env.TEST_PAUSE_AFTER_LINK) { process.stderr.write('linked\\n'); await new Promise(() => {}); }\n      for (const suffix of sidecarSuffixes) {",
      );
  }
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
function run(script, path, input, extraEnv = {}) {
  return spawnSync(process.execPath, [join(fixture, script)], {
    input,
    env: { ...process.env, DATABASE_URL: `file:${path}`, ...extraEnv },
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
  const unfinished = new DatabaseSync(newer);
  unfinished.exec('UPDATE _prisma_migrations SET finished_at = NULL');
  unfinished.close();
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
    env: { ...process.env, DATABASE_URL: `file:${target}`, TEST_READY: '1' },
  });
  child.stdin.write(original.subarray(0, 100));
  await ready(child, 'ready');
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
  await ready(child, 'linked');
  child.kill('SIGKILL');
  await new Promise((r) => child.on('exit', r));
  assert.deepEqual(readFileSync(target), original);
});

function ready(child, marker) {
  return new Promise((resolve, reject) => {
    child.stderr.on('data', (chunk) => {
      if (chunk.toString().includes(marker)) resolve();
    });
    child.on('exit', () => reject(new Error(`child exited before ${marker}`)));
  });
}
function writer(path, statements) {
  return spawn(process.execPath, [
    '--disable-warning=ExperimentalWarning',
    '-e',
    `
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(process.argv[1]);
    ${statements}
    console.error('ready');
    setInterval(() => {}, 1000);
  `,
    path,
  ]);
}
test('recovers a hot rollback journal before preserving the old database', async () => {
  const target = join(fixture, 'hot.db');
  database(target);
  const db = new DatabaseSync(target);
  db.exec(
    "INSERT INTO JobOffer VALUES (42); CREATE TABLE payload (value TEXT); WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<500) INSERT INTO payload SELECT printf('%04000d',x) FROM n;",
  );
  db.close();
  const child = writer(
    target,
    `db.exec("PRAGMA journal_mode=DELETE; PRAGMA cache_size=5; BEGIN IMMEDIATE; UPDATE JobOffer SET id=99; UPDATE payload SET value=replace(value, '0', '1');");`,
  );
  await ready(child, 'ready');
  assert.ok(existsSync(target + '-journal'));
  child.kill('SIGKILL');
  await new Promise((r) => child.on('exit', r));
  const source = join(fixture, 'source.db');
  const result = run('restore', target, readFileSync(source));
  assert.equal(result.status, 0, result.stderr.toString());
  const previous = readdirSync(fixture).find(
    (name) => name.startsWith('hot.db.before-restore-') && !name.endsWith('-journal'),
  );
  assert.ok(previous);
  const old = new DatabaseSync(join(fixture, previous), { readOnly: true });
  assert.equal(old.prepare('SELECT id FROM JobOffer').get().id, 42);
  assert.equal(old.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  old.close();
  const restored = new DatabaseSync(target, { readOnly: true });
  assert.equal(restored.prepare('SELECT count(*) AS n FROM JobOffer').get().n, 0);
  restored.close();
});
test('refuses restore while another process holds a write lock', async () => {
  const target = join(fixture, 'locked.db');
  database(target);
  const original = readFileSync(target);
  const child = writer(target, "db.exec('BEGIN IMMEDIATE; INSERT INTO JobOffer VALUES (7)');");
  await ready(child, 'ready');
  try {
    const result = run('restore', target, readFileSync(join(fixture, 'source.db')));
    assert.equal(result.status, 1);
    assert.match(result.stderr.toString(), /stop it first with docker compose stop api/);
    assert.deepEqual(readFileSync(target), original);
  } finally {
    child.kill('SIGKILL');
    await new Promise((r) => child.on('exit', r));
  }
});

test('restores over garbage and truncated databases while preserving their bytes', () => {
  const backup = readFileSync(join(fixture, 'source.db'));
  for (const [name, damaged] of [
    ['garbage.db', Buffer.from('this is not sqlite')],
    ['truncated.db', backup.subarray(0, 100)],
  ]) {
    const target = join(fixture, name);
    writeFileSync(target, damaged);
    const result = run('restore', target, backup);
    assert.equal(result.status, 0, result.stderr.toString());
    assert.match(result.stderr.toString(), /Current database is unreadable/);
    assert.deepEqual(readFileSync(target), backup);
    const previous = readdirSync(fixture).find((file) =>
      file.startsWith(name + '.before-restore-'),
    );
    assert.ok(previous);
    assert.deepEqual(readFileSync(join(fixture, previous)), damaged);
  }
});
test('failed swap removes its previous database link', () => {
  const target = join(fixture, 'failure.db');
  database(target);
  const original = readFileSync(target);
  const result = run('restore', target, readFileSync(join(fixture, 'source.db')), {
    YAJOB_TEST_RESTORE_FAULT: 'rename',
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr.toString(), /Injected swap rename failure/);
  assert.deepEqual(readFileSync(target), original);
  assert.equal(
    readdirSync(fixture).filter((name) => name.startsWith('failure.db.before-restore-')).length,
    0,
  );
});
test('rollback continues after a sidecar rename failure and reports original error', () => {
  const target = join(fixture, 'sidecar.db');
  writeFileSync(target, 'corrupt');
  writeFileSync(target + '-journal', 'journal');
  writeFileSync(target + '-shm', 'shm');
  const result = run('restore', target, readFileSync(join(fixture, 'source.db')), {
    YAJOB_TEST_RESTORE_FAULT: 'rollback-sidecar',
    TEST_CREATE_SIDECARS: '1',
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr.toString(), /Restore failed: Injected swap rename failure/);
  assert.match(result.stderr.toString(), /Restore cleanup failed for .*sidecar.db-shm/);
  assert.equal(readFileSync(target + '-journal', 'utf8'), 'journal');
  assert.equal(readFileSync(target, 'utf8'), 'corrupt');
  assert.equal(
    readdirSync(fixture).filter(
      (name) => name.startsWith('sidecar.db.before-restore-') && !name.endsWith('-shm'),
    ).length,
    0,
  );
});
test('directory fsync failure warns but keeps a successful restore', () => {
  const target = join(fixture, 'fsync.db');
  database(target);
  const backup = readFileSync(join(fixture, 'source.db'));
  const result = run('restore', target, backup, { YAJOB_TEST_RESTORE_FAULT: 'fsync' });
  assert.equal(result.status, 0, result.stderr.toString());
  assert.match(result.stderr.toString(), /Warning: could not sync directory/);
  assert.match(result.stderr.toString(), /Restored database.*previous database kept/);
  assert.deepEqual(readFileSync(target), backup);
});
