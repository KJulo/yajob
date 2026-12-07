import { Module, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { Env } from '../../../../config/env.js';
import { HttpClient, LINKEDIN_SOURCE_POLICY } from '../../../../http/index.js';
import { LINKEDIN_SOURCE } from './linkedin.parser.js';
import {
  LINKEDIN_PROVIDER_OPTIONS,
  LinkedInProvider,
  type LinkedInProviderOptions,
} from './linkedin.provider.js';

/**
 * LinkedIn job source module (opt-in restricted source). Registers `LINKEDIN_SOURCE_POLICY` on the
 * shared `HttpClient` at startup and provides `LinkedInProvider` to the provider registry.
 */
@Module({
  providers: [
    {
      provide: LINKEDIN_PROVIDER_OPTIONS,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>): LinkedInProviderOptions => ({
        maxPages: config.get('LINKEDIN_MAX_PAGES', { infer: true }),
        fetchDetail: config.get('LINKEDIN_FETCH_DETAIL', { infer: true }),
      }),
    },
    LinkedInProvider,
  ],
})
export class LinkedInSourceModule implements OnModuleInit {
  constructor(private readonly http: HttpClient) {}

  onModuleInit(): void {
    this.http.registerSource(LINKEDIN_SOURCE, LINKEDIN_SOURCE_POLICY);
  }
}
