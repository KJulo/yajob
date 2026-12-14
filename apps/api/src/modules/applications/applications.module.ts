import { Module } from '@nestjs/common';

import { ApplicationsService } from './applications.service.js';

/** Application Tracker: the applications you send and their status. */
@Module({
  providers: [ApplicationsService],
  exports: [ApplicationsService],
})
export class ApplicationsModule {}
