import { Module } from '@nestjs/common';

import { DiscoveryModule } from '../../../modules/discovery/index.js';
import { ExportCommand } from './export.command.js';

@Module({ imports: [DiscoveryModule], providers: [ExportCommand] })
export class ExportCommandModule {}
