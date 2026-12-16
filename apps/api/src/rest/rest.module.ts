import { Module } from '@nestjs/common';
import { DiscoveryModule } from '../modules/discovery/index.js';
import { JobsController } from './jobs.controller.js';
import { OpenApiController, openApiProvider } from './openapi.controller.js';
@Module({
  imports: [DiscoveryModule],
  controllers: [JobsController, OpenApiController],
  providers: [openApiProvider],
})
export class RestModule {}
