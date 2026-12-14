import { Module } from '@nestjs/common';

import { ApplicationsModule } from '../../../modules/applications/index.js';
import { DiscoveryModule } from '../../../modules/discovery/index.js';
import {
  ApplyCommand,
  StatusCommand,
  NoteCommand,
  ApplicationsCommand,
} from './applications.command.js';

@Module({
  imports: [ApplicationsModule, DiscoveryModule],
  providers: [ApplyCommand, StatusCommand, NoteCommand, ApplicationsCommand],
})
export class ApplicationsCommandModule {}
