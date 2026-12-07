import 'reflect-metadata';

import { type INestApplication, Logger as NestLogger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { API_BASE_PATH } from '@yajob/shared';
import { Logger } from 'nestjs-pino';

import { AppModule } from './app.module.js';
import type { Env } from './config/env.js';

const CONTEXT = 'Bootstrap';

// Every startup failure is logged exactly once. Nest logs some of them itself before rethrowing
// (see the comments below), so those are not logged again here.
async function bootstrap(): Promise<void> {
  // Nest logs the failures of `NestFactory.create` (an invalid environment, a missing provider) and
  // of the app's synchronous methods.
  const app = await NestFactory.create(AppModule, { bufferLogs: true, abortOnError: false });
  try {
    await start(app);
  } catch (error) {
    try {
      await app.close();
    } catch (closeError) {
      new NestLogger(CONTEXT).error(closeError);
    }
    throw error;
  }
}

async function start(app: INestApplication): Promise<void> {
  const logger = app.get(Logger);
  app.useLogger(logger);
  app.setGlobalPrefix(API_BASE_PATH);
  app.enableShutdownHooks();

  // Runs the lifecycle hooks (`onModuleInit`, `onApplicationBootstrap`). Nest does not log their
  // failures, and `listen()` would otherwise run them implicitly.
  try {
    await app.init();
  } catch (error) {
    logger.error(error, CONTEXT);
    throw error;
  }

  const config = app.get<ConfigService<Env, true>>(ConfigService);
  const host = config.get('HOST', { infer: true });
  const port = config.get('PORT', { infer: true });
  // Nest logs listen failures itself: a port in use (EADDRINUSE), a privileged port (EACCES), an
  // address that is not available (EADDRNOTAVAIL).
  await app.listen(port, host);

  const address = host.includes(':') ? `[${host}]` : host;
  logger.log(`YaJob API listening on http://${address}:${String(port)}${API_BASE_PATH}`, CONTEXT);
}

bootstrap().catch(() => {
  // Already logged (see above); only set the exit code.
  process.exitCode = 1;
});
