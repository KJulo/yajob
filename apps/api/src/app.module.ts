import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { ORPCModule } from '@orpc/nest';
import { LoggerModule } from 'nestjs-pino';

import { type Env, validateEnv } from './config/env.js';
import { ENV_FILE_PATH } from './config/paths.js';
import { DatabaseModule } from './database/index.js';
import { HttpClientModule } from './http/index.js';
import { createLoggerOptions } from './logging/logger-options.js';
import { ApplicationsModule } from './modules/applications/index.js';
import { DiscoveryModule } from './modules/discovery/index.js';
import { HealthModule } from './modules/health/index.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      validate: validateEnv,
      // `override` stays off: variables set in the process environment win over the file.
      envFilePath: ENV_FILE_PATH,
      // Tests must not depend on a developer's local `.env`; they set what they need explicitly.
      ignoreEnvFile: process.env.NODE_ENV === 'test',
    }),
    LoggerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) =>
        createLoggerOptions({
          NODE_ENV: config.get('NODE_ENV', { infer: true }),
          LOG_LEVEL: config.get('LOG_LEVEL', { infer: true }),
        }),
    }),
    // In-process events: modules react to each other's events instead of importing internals.
    EventEmitterModule.forRoot(),
    DatabaseModule,
    HttpClientModule,
    ORPCModule.forRoot({}),
    HealthModule,
    DiscoveryModule,
    ApplicationsModule,
  ],
})
export class AppModule {}
