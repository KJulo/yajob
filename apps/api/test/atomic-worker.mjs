import { createRequire } from 'node:module';
import process from 'node:process';
import { setTimeout } from 'node:timers';
import { PrismaClient } from '../dist/generated/prisma/client.js';
import { createSqliteAdapter } from '../dist/database/sqlite-adapter.js';
import { ApplicationsService } from '../dist/modules/applications/index.js';

if (process.env.ATOMIC_MODE === 'lock') {
  const require = createRequire(import.meta.resolve('@prisma/adapter-better-sqlite3'));
  const Database = require('better-sqlite3');
  const db = new Database(process.env.ATOMIC_URL.slice(5));
  db.exec('BEGIN IMMEDIATE');
  db.prepare('UPDATE Application SET status = ? WHERE id = ?').run(
    'withdrawn',
    process.env.ATOMIC_ID,
  );
  process.send('ready');
  setTimeout(() => {
    db.exec('COMMIT');
    db.close();
    process.exit(0);
  }, 200);
} else {
  const client = new PrismaClient({ adapter: createSqliteAdapter(process.env.ATOMIC_URL) });
  const service = new ApplicationsService(client, { get: () => 7 });
  process.send('ready');
  process.on('message', async () => {
    try {
      const result = await service.apply(JSON.parse(process.env.ATOMIC_INPUT));
      process.send({ result });
    } catch (error) {
      process.send({ error: { name: error.name, reason: error.reason } });
    } finally {
      await client.$disconnect();
      process.disconnect();
    }
  });
}
