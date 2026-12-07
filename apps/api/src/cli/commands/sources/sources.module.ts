import { Module } from '@nestjs/common';

import { DiscoveryModule } from '../../../modules/discovery/index.js';
import { SourcesCommand } from './sources.command.js';

@Module({ imports: [DiscoveryModule], providers: [SourcesCommand] })
export class SourcesCommandModule {}
