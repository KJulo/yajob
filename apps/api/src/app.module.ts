import { Module } from '@nestjs/common';
import { ORPCModule } from '@orpc/nest';

import { CoreModule } from './core.module.js';
import { HealthModule } from './modules/health/index.js';

/** Root module of the REST API: the shared core plus the HTTP transport (oRPC) and its endpoints. */
@Module({
  imports: [CoreModule.forRoot({ logDestination: 'stdout' }), ORPCModule.forRoot({}), HealthModule],
})
export class AppModule {}
