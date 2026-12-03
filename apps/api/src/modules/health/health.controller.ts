import { Controller } from '@nestjs/common';
import { Implement, implement } from '@orpc/nest';
import { contract } from '@yajob/shared';

@Controller()
export class HealthController {
  @Implement(contract.health.check)
  check() {
    return implement(contract.health.check).handler(() => ({
      status: 'ok',
      uptimeSeconds: process.uptime(),
    }));
  }
}
