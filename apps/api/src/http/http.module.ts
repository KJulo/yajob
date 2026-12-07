import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PinoLogger } from 'nestjs-pino';

import type { Env } from '../config/env.js';
import { HttpClient } from './http-client.js';
import { httpClientConfigFromEnv } from './http-config.js';

/**
 * Provides one `HttpClient` to every module, so all providers of a source share its rate limiter.
 * Imported once, by the root module. Needs the global `ConfigModule` and nestjs-pino's
 * `LoggerModule`.
 */
@Global()
@Module({
  providers: [
    {
      provide: HttpClient,
      inject: [ConfigService, PinoLogger],
      useFactory: (config: ConfigService<Env, true>, logger: PinoLogger) => {
        logger.setContext(HttpClient.name);
        const read = <K extends keyof Env>(key: K): Env[K] => config.get(key, { infer: true });
        return new HttpClient(httpClientConfigFromEnv(read), { logger });
      },
    },
  ],
  exports: [HttpClient],
})
export class HttpClientModule {}
