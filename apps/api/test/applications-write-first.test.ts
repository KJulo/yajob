import { ConfigService } from '@nestjs/config';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { Env } from '../src/config/env.js';
import type { PrismaService } from '../src/database/index.js';
import { createSqliteAdapter } from '../src/database/sqlite-adapter.js';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { ApplicationsService } from '../src/modules/applications/index.js';
import { createTestDatabase, type TestDatabase } from './database.js';

// The write-first rule (docs/data-model.md): a transaction that reads an application before writing
// must send a write on its row as its first SQL statement, so SQLite takes the write lock up front.
// Checked on the statements Prisma actually sends, from its query log.
describe('ApplicationsService write-first transactions', () => {
  let db: TestDatabase;
  let client: PrismaClient<'query'>;
  let statements: string[];
  let applications: ApplicationsService;

  beforeEach(async () => {
    db = await createTestDatabase();
    client = new PrismaClient({
      adapter: createSqliteAdapter(db.url),
      log: [{ emit: 'event', level: 'query' }],
    });
    statements = [];
    client.$on('query', (event) => {
      statements.push(event.query);
    });
    applications = new ApplicationsService(
      client as unknown as PrismaService,
      { get: () => 7 } as unknown as ConfigService<Env, true>,
    );
  });

  afterEach(async () => {
    await client.$disconnect();
    await db.cleanup();
  });

  /** The SQL statements a call sends, without transaction control. */
  async function statementsOf(call: () => Promise<unknown>): Promise<string[]> {
    statements = [];
    await call();
    return statements.filter((sql) => !/^(BEGIN|COMMIT|ROLLBACK)\b/i.test(sql.trimStart()));
  }

  it('starts every read-then-write transaction with an UPDATE of the application row', async () => {
    await db.prisma.jobOffer.create({
      data: {
        id: 'offer-1',
        source: 'getonbrd',
        externalId: 'e1',
        url: 'u',
        title: 't',
        company: 'c',
      },
    });
    const { id } = await applications.create({ url: 'https://example.com/a' });

    let contactId = '';
    const calls: Record<string, () => Promise<unknown>> = {
      changeStatus: () => applications.changeStatus(id, 'applied'),
      addNote: () => applications.addNote(id, 'note'),
      linkJobOffer: () => applications.linkJobOffer(id, { jobOfferId: 'offer-1' }),
      addContact: async () => {
        contactId = (await applications.addContact(id, { name: 'Ana' })).id;
      },
      updateContact: () => applications.updateContact(id, contactId, { role: 'Recruiter' }),
      removeContact: () => applications.removeContact(id, contactId),
    };
    for (const [name, call] of Object.entries(calls)) {
      const [first] = await statementsOf(call);
      expect(first, name).toMatch(/^UPDATE `main`\.`Application` SET /);
    }
  });

  it('starts create with the application INSERT', async () => {
    const [first] = await statementsOf(() =>
      applications.create({ url: 'https://example.com/a', note: 'n' }),
    );
    expect(first).toMatch(/^INSERT INTO `main`\.`Application`/);
  });

  it('starts apply with a single UPDATE before reading', async () => {
    const statements = await statementsOf(() =>
      applications.apply({ url: 'https://example.com/a', status: 'applied' }),
    );
    expect(statements[0]).toMatch(/^UPDATE `main`\.`Application` SET /);
    expect(statements[1]).toMatch(/^SELECT /);
  });
});
