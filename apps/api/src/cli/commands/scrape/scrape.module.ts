import { Module } from '@nestjs/common';
import { DiscoveryModule } from '../../../modules/discovery/index.js';
import { ScrapeCommand } from './scrape.command.js';

@Module({ imports: [DiscoveryModule], providers: [ScrapeCommand] })
export class ScrapeCommandModule {}
