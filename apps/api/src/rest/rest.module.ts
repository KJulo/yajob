import { Module } from '@nestjs/common';
import { DiscoveryModule } from '../modules/discovery/index.js';
import { ApplicationsModule } from '../modules/applications/index.js';
import { ApplicationsController } from './applications.controller.js';
import { JobsController } from './jobs.controller.js';
import { OpenApiController, openApiProvider } from './openapi.controller.js';
@Module({
  imports: [DiscoveryModule, ApplicationsModule],
  controllers: [JobsController, ApplicationsController, OpenApiController],
  providers: [openApiProvider],
})
export class RestModule {}
