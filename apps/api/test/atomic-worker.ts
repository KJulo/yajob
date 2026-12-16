import { createRequire } from 'node:module';
import process from 'node:process';
import { setTimeout } from 'node:timers';
import type { ConfigService } from '@nestjs/config';
import type { Env } from '../src/config/env.js';
import type { PrismaService } from '../src/database/index.js';
import { createSqliteAdapter } from '../src/database/sqlite-adapter.js';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { ApplicationsService, type ApplyInput } from '../src/modules/applications/index.js';

const databaseUrl = process.env.ATOMIC_URL ?? '';
if (process.env.ATOMIC_MODE === 'lock') {
  const require = createRequire(import.meta.resolve('@prisma/adapter-better-sqlite3'));
  const Database = require('better-sqlite3') as new (path: string) => {
    exec(sql: string): void;
    prepare(sql: string): { run(status: string, id: string): void };
    close(): void;
  };
  const db = new Database(databaseUrl.slice(5));
  db.exec('BEGIN IMMEDIATE');
  db.prepare('UPDATE Application SET status = ? WHERE id = ?').run(
    'withdrawn',
    process.env.ATOMIC_ID ?? '',
  );
  process.send?.('ready');
  setTimeout(() => {
    db.exec('COMMIT');
    db.close();
    process.exit(0);
  }, 200);
} else {
  const client = new PrismaClient({ adapter: createSqliteAdapter(databaseUrl) });
  const service = new ApplicationsService(
    client as unknown as PrismaService,
    { get: () => 7 } as unknown as ConfigService<Env, true>,
  );
  process.send?.('ready');
  process.on('message', () => {
    void (async () => {
      try {
        const result =
          process.env.ATOMIC_MODE === 'withdraw'
            ? await service.changeStatus(process.env.ATOMIC_ID ?? '', 'withdrawn')
            : await service.apply(JSON.parse(process.env.ATOMIC_INPUT ?? '{}') as ApplyInput);
        process.send?.({ result });
      } catch (error) {
        const failure = error as { name?: string; reason?: string };
        process.send?.({ error: { name: failure.name, reason: failure.reason } });
      } finally {
        await client.$disconnect();
        process.disconnect();
      }
    })();
  });
}
