import { Module } from '@nestjs/common';

import { DiscoveryModule } from '../../../modules/discovery/index.js';
import { ListCommand } from './list.command.js';

@Module({ imports: [DiscoveryModule], providers: [ListCommand] })
export class ListCommandModule {}
