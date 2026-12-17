import { oc } from '@orpc/contract';
import { z } from 'zod';

/** Response of the health check: the API is up and how long it has been running. */
export const HealthStatusSchema = z.object({
  status: z.literal('ok'),
  /** Seconds since the API process started. */
  uptimeSeconds: z.number().nonnegative(),
});

export type HealthStatus = z.infer<typeof HealthStatusSchema>;

export const healthContract = {
  /** `GET /api/v1/health`: liveness probe for the dashboard, clients and container health checks. */
  check: oc
    .route({
      method: 'GET',
      path: '/health',
      summary: 'Health check',
      tags: ['health'],
      spec: (current) => ({ ...current, security: [] }),
    })
    .output(HealthStatusSchema),
};
