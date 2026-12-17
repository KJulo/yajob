import { type DynamicModule, Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { LoggerModule } from 'nestjs-pino';

import { type Env, validateEnv } from './config/env.js';
import { ENV_FILE_PATH } from './config/paths.js';
import { DatabaseModule } from './database/index.js';
import { HttpClientModule } from './http/index.js';
import { createLoggerOptions, type LogDestination } from './logging/logger-options.js';
import { ApplicationsModule } from './modules/applications/index.js';
import { DiscoveryModule } from './modules/discovery/index.js';

export interface CoreModuleOptions {
  /** Where log lines go: stdout for the API, stderr for the CLI. */
  readonly logDestination: LogDestination;
  /** Optional file path for log output instead of stdout/stderr (used by tests). */
  readonly logFile?: string;
  /** Whether to ignore `apps/api/.env`. Defaults to `process.env.NODE_ENV === 'test'`. */
  readonly ignoreEnvFile?: boolean;
  /**
   * Defaults that replace the environment schema's own for this entry point (for example a
   * quieter `LOG_LEVEL` for the CLI). A value set in the process environment or in `.env` still
   * wins over them.
   */
  readonly envDefaults?: Partial<Record<keyof Env, string>>;
}

/**
 * Everything the API and the CLI share: configuration, logging, events, the database, the outbound
 * HTTP client and the service modules. Each entry point imports it once, from its root module
 * (`AppModule` for the REST API, `CliModule` for the `yajob` CLI), and adds only its own transport,
 * so both run the same services in-process.
 */
@Module({})
export class CoreModule {
  static forRoot(options: CoreModuleOptions): DynamicModule {
    const envDefaults = options.envDefaults ?? {};
    return {
      module: CoreModule,
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          cache: true,
          validate: (config) => validateEnv({ ...envDefaults, ...config }),
          // `override` stays off: variables set in the process environment win over the file.
          envFilePath: ENV_FILE_PATH,
          // Tests must not depend on a developer's local `.env`; they set what they need explicitly.
          ignoreEnvFile: options.ignoreEnvFile ?? process.env.NODE_ENV === 'test',
        }),
        LoggerModule.forRootAsync({
          inject: [ConfigService],
          useFactory: (config: ConfigService<Env, true>) =>
            createLoggerOptions(
              {
                NODE_ENV: config.get('NODE_ENV', { infer: true }),
                LOG_LEVEL: config.get('LOG_LEVEL', { infer: true }),
              },
              options.logDestination,
              options.logFile,
            ),
        }),
        // In-process events: modules react to each other's events instead of importing internals.
        EventEmitterModule.forRoot(),
        DatabaseModule,
        HttpClientModule,
        DiscoveryModule,
        ApplicationsModule,
      ],
    };
  }
}
