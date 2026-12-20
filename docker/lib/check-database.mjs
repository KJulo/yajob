import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function checkDatabase(path, apiRoot) {
  const database = new DatabaseSync(path, { readOnly: true });
  try {
    const results = database.prepare('PRAGMA integrity_check').all();
    if (results.length !== 1 || results[0].integrity_check !== 'ok')
      throw new Error('integrity_check failed');
    const tables = database
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('JobOffer', '_prisma_migrations')",
      )
      .all();
    if (tables.length !== 2)
      throw new Error(
        `missing YaJob tables: ${['JobOffer', '_prisma_migrations'].filter((name) => !tables.some((row) => row.name === name)).join(', ')}`,
      );
    const known = new Set(
      readdirSync(join(apiRoot, 'prisma', 'migrations'), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name),
    );
    const unknown = database
      .prepare('SELECT migration_name FROM _prisma_migrations WHERE rolled_back_at IS NULL')
      .all()
      .map((row) => row.migration_name)
      .filter((name) => !known.has(name));
    return unknown;
  } finally {
    database.close();
  }
}
