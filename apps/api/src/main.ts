import 'reflect-metadata';

import { type INestApplication, Logger as NestLogger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { API_BASE_PATH } from '@yajob/shared';
import { Logger } from 'nestjs-pino';

import { AppModule } from './app.module.js';
import type { Env } from './config/env.js';
import { shouldWarnUnauthenticatedExposure } from './config/host.js';

const CONTEXT = 'Bootstrap';
const UNAUTHENTICATED_EXPOSURE_WARNING =
  'YaJob API is exposed without authentication: anyone who can reach this port can read and change your data (the Host allowlist does not stop them because a client can send "Host: localhost"). Set AUTH_USERNAME and AUTH_PASSWORD to require HTTP Basic authentication.';

// Every startup failure is logged exactly once. Nest logs some of them itself before rethrowing
// (see the comments below), so those are not logged again here.
async function bootstrap(): Promise<void> {
  // Nest logs the failures of `NestFactory.create` (an invalid environment, a missing provider) and
  // of the app's synchronous methods.
  const app = await NestFactory.create(AppModule, { bufferLogs: true, abortOnError: false });
  const config = app.get<ConfigService<Env, true>>(ConfigService);
  try {
    await start(app, config);
  } catch (error) {
    try {
      await app.close();
    } catch (closeError) {
      new NestLogger(CONTEXT).error(closeError);
    }
    // Failures inside `start` are logged at error through pino, which drops them when LOG_LEVEL is
    // `fatal` or `silent`. A startup failure must never be silent, so write it to stderr then.
    const logLevel = config.get('LOG_LEVEL', { infer: true });
    if (logLevel === 'fatal' || logLevel === 'silent') {
      process.stderr.write(`YaJob API failed to start: ${String(error)}\n`);
    }
    throw error;
  }
}

async function start(app: INestApplication, config: ConfigService<Env, true>): Promise<void> {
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

  const host = config.get('HOST', { infer: true });
  const port = config.get('PORT', { infer: true });
  // Nest logs listen failures itself: a port in use (EADDRINUSE), a privileged port (EACCES), an
  // address that is not available (EADDRNOTAVAIL).
  await app.listen(port, host);

  const address = host.includes(':') ? `[${host}]` : host;
  logger.log(`YaJob API listening on http://${address}:${String(port)}${API_BASE_PATH}`, CONTEXT);

  if (
    shouldWarnUnauthenticatedExposure({
      HOST: host,
      PUBLISH_ADDRESS: config.get('PUBLISH_ADDRESS', { infer: true }),
      AUTH_USERNAME: config.get('AUTH_USERNAME', { infer: true }),
      AUTH_PASSWORD: config.get('AUTH_PASSWORD', { infer: true }),
    })
  ) {
    logger.warn(UNAUTHENTICATED_EXPOSURE_WARNING, CONTEXT);
    // `logger.warn` is dropped when LOG_LEVEL is `error`, `fatal`, or `silent`; write directly to
    // stderr in those cases so an unauthenticated exposed API is never silent at startup.
    const logLevel = config.get('LOG_LEVEL', { infer: true });
    if (logLevel === 'error' || logLevel === 'fatal' || logLevel === 'silent') {
      process.stderr.write(`${UNAUTHENTICATED_EXPOSURE_WARNING}\n`);
    }
  }
}

bootstrap().catch(() => {
  // Already logged (see above); only set the exit code.
  process.exitCode = 1;
});
