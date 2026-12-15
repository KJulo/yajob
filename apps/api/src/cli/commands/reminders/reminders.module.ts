import { Module } from '@nestjs/common';

import { ApplicationsModule } from '../../../modules/applications/index.js';
import { RemindCommand, RemindersCommand } from './reminders.command.js';

@Module({ imports: [ApplicationsModule], providers: [RemindCommand, RemindersCommand] })
export class RemindersCommandModule {}
