import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { Env } from '../config/env.js';
import { PrismaClient } from '../generated/prisma/client.js';
import { createSqliteAdapter } from './sqlite-adapter.js';

/**
 * The Prisma client as a Nest provider. It connects during `app.init()` (so a database that cannot
 * be opened fails the bootstrap) and disconnects on `app.close()`.
 *
 * Every table has an owning module (see apps/api/README.md); only that module's services query it.
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  constructor(config: ConfigService<Env, true>) {
    super({ adapter: createSqliteAdapter(config.get('DATABASE_URL', { infer: true })) });
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
