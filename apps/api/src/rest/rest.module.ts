import { Module, type MiddlewareConsumer, type NestModule } from '@nestjs/common';
import { DiscoveryModule } from '../modules/discovery/index.js';
import { ApplicationsModule } from '../modules/applications/index.js';
import { ApplicationsController } from './applications.controller.js';
import { JobsController } from './jobs.controller.js';
import { OpenApiController, openApiProvider } from './openapi.controller.js';
import { BasicAuthMiddleware } from './basic-auth.middleware.js';
import { RequestGuard } from './request-guard.js';
@Module({
  imports: [DiscoveryModule, ApplicationsModule],
  controllers: [JobsController, ApplicationsController, OpenApiController],
  providers: [openApiProvider],
})
export class RestModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(RequestGuard, BasicAuthMiddleware).forRoutes('*');
  }
}
