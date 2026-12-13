import { Module } from '@nestjs/common';
import { DiscoveryModule } from '../../../modules/discovery/index.js';
import { ScrapeCommand, ScrapeSignals } from './scrape.command.js';

@Module({ imports: [DiscoveryModule], providers: [ScrapeCommand, ScrapeSignals] })
export class ScrapeCommandModule {}
