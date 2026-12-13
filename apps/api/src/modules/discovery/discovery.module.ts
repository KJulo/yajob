import { Module } from '@nestjs/common';
import { DiscoveryModule as NestDiscoveryModule } from '@nestjs/core';

import { JobOfferStore } from './deduplication/job-offer.store.js';
import { JobOfferQueryService } from './offers/job-offer-query.service.js';
import { SearchProfileService } from './profiles/search-profile.service.js';
import { JobProviderRegistry } from './providers/job-provider.registry.js';
import { ScrapeRunService } from './scrape/scrape-run.service.js';
import { ScrapeRunStore } from './scrape/scrape-run.store.js';
import { JOB_SOURCE_MODULES } from './sources/index.js';

/** Job Discovery: providers, keyword engine, dedup and scrape runs. */
@Module({
  // Nest's DiscoveryModule (not this one) lets the registry find the `@RegisterJobProvider()`
  // classes contributed by the source modules.
  imports: [NestDiscoveryModule, ...JOB_SOURCE_MODULES],
  providers: [
    JobProviderRegistry,
    JobOfferStore,
    JobOfferQueryService,
    ScrapeRunStore,
    ScrapeRunService,
    SearchProfileService,
  ],
  exports: [
    JobProviderRegistry,
    JobOfferStore,
    JobOfferQueryService,
    ScrapeRunService,
    SearchProfileService,
  ],
})
export class DiscoveryModule {}
