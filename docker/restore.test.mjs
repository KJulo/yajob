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
  chmodSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const apiRoot = resolve('apps/api');
if (!existsSync(join(apiRoot, 'dist/config/database-url.js'))) {
  throw new Error('apps/api/dist is missing; run pnpm typecheck or pnpm build first');
}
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
    // Test-only source rewrites inject failures without exposing hooks in the image.
    source = source
      .replace(
        '        linkSync(path, previousPath);',
        "        if (process.env.YAJOB_TEST_RESTORE_FAULT === 'copy') { const error = new Error('link unsupported'); error.code = 'EPERM'; throw error; }\n        linkSync(path, previousPath);",
      )
      .replace(
        'try { copyFileSync(path, previousPath, 1); }',
        "try { if (process.env.YAJOB_TEST_RESTORE_FAULT === 'copy') { writeFileSync(previousPath, 'partial'); const error = new Error('Injected copy failure'); error.code = 'ENOSPC'; throw error; } copyFileSync(path, previousPath, 1); }",
      )
      .replace(
        '    renameSync(temporaryPath, path);',
        "    if (['rename', 'rollback-sidecar'].includes(process.env.YAJOB_TEST_RESTORE_FAULT)) throw new Error('Injected swap rename failure');\n    renameSync(temporaryPath, path);",
      )
      .replace(
        '          renameSync(previousPath + suffix, path + suffix);',
        "          if (process.env.YAJOB_TEST_RESTORE_FAULT === 'rollback-sidecar' && suffix === '-shm') throw new Error('Injected sidecar rollback failure');\n          renameSync(previousPath + suffix, path + suffix);",
      )
      .replace(
        "      const directory = openSync(dirname(path), 'r');",
        "      if (process.env.YAJOB_TEST_RESTORE_FAULT === 'fsync') throw new Error('Injected directory fsync failure');\n      const directory = openSync(dirname(path), 'r');",
      )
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
database(join(fixture, 'source.db'));
function run(script, path, input, extraEnv = {}) {
  return spawnSync(process.execPath, [join(fixture, script)], {
    input,
    env: { ...process.env, DATABASE_URL: `file:${path}`, ...extraEnv },
  });
}
test('backup and restore reject empty databases and handle newer migrations', () => {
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
  const newerBackup = run('backup', newer);
  assert.equal(newerBackup.status, 0);
  assert.match(newerBackup.stderr.toString(), /future_migration.*backup is written anyway/);
  assert.ok(newerBackup.stdout.length > 0);
  assert.match(
    run('restore', join(fixture, 'target.db'), readFileSync(newer)).stderr.toString(),
    /future_migration.*upgrade YaJob/,
  );
});
test('restore creates missing directory', () => {
  const source = join(fixture, 'source.db');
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

test('failed fallback copy removes the partial copy', () => {
  const target = join(fixture, 'partial.db');
  database(target);
  const original = readFileSync(target);
  const result = run('restore', target, readFileSync(join(fixture, 'source.db')), {
    YAJOB_TEST_RESTORE_FAULT: 'copy',
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr.toString(), /Injected copy failure/);
  assert.deepEqual(readFileSync(target), original);
  assert.equal(
    readdirSync(fixture).filter((name) => name.startsWith('partial.db.before-restore-')).length,
    0,
  );
});
test('moves orphan sidecars aside before restoring', () => {
  const target = join(fixture, 'orphan.db');
  writeFileSync(target + '-wal', 'wal');
  writeFileSync(target + '-shm', 'shm');
  const result = run('restore', target, readFileSync(join(fixture, 'source.db')));
  assert.equal(result.status, 0, result.stderr.toString());
  assert.match(result.stderr.toString(), /Moved orphan sidecar/);
  assert.ok(!existsSync(target + '-wal'));
  assert.ok(!existsSync(target + '-shm'));
  const previous = readdirSync(fixture).find(
    (name) => name.startsWith('orphan.db.before-restore-') && name.endsWith('-wal'),
  );
  assert.equal(readFileSync(join(fixture, previous), 'utf8'), 'wal');
  assert.equal(readFileSync(join(fixture, previous.replace(/-wal$/, '-shm')), 'utf8'), 'shm');
});
test('read-only current database aborts restore', { skip: process.getuid?.() === 0 }, () => {
  const target = join(fixture, 'readonly.db');
  database(target);
  const original = readFileSync(target);
  chmodSync(target, 0o444);
  try {
    const result = run('restore', target, readFileSync(join(fixture, 'source.db')));
    assert.equal(result.status, 1, result.stderr.toString());
    assert.match(result.stderr.toString(), /readonly.db.*(?:EACCES|SQLITE|SQLite)/);
    assert.deepEqual(readFileSync(target), original);
  } finally {
    chmodSync(target, 0o600);
  }
});
