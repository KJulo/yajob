import 'reflect-metadata';

import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { API_BASE_PATH } from '@yajob/shared';
import { Logger } from 'nestjs-pino';

import { AppModule } from './app.module.js';
import type { Env } from './config/env.js';

async function bootstrap(): Promise<void> {
  // Nest logs startup errors itself (an invalid environment, a port in use) and rejects.
  const app = await NestFactory.create(AppModule, { bufferLogs: true, abortOnError: false });
  const logger = app.get(Logger);
  app.useLogger(logger);
  app.setGlobalPrefix(API_BASE_PATH);
  app.enableShutdownHooks();

  const config = app.get<ConfigService<Env, true>>(ConfigService);
  const host = config.get('HOST', { infer: true });
  const port = config.get('PORT', { infer: true });
  await app.listen(port, host);

  const address = host.includes(':') ? `[${host}]` : host;
  logger.log(
    `YaJob API listening on http://${address}:${String(port)}${API_BASE_PATH}`,
    'Bootstrap',
  );
}

bootstrap().catch(() => {
  // Already logged by Nest; only set the exit code.
  process.exitCode = 1;
});
