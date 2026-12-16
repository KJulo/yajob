import { Module } from '@nestjs/common';
import { DiscoveryModule } from '../../../modules/discovery/index.js';
import { ApplicationsModule } from '../../../modules/applications/index.js';
import { ScrapeCommand, ScrapeSignals } from './scrape.command.js';

@Module({
  imports: [DiscoveryModule, ApplicationsModule],
  providers: [ScrapeCommand, ScrapeSignals],
})
export class ScrapeCommandModule {}
