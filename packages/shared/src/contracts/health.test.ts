import { describe, expect, it } from 'vitest';

import { HealthStatusSchema } from './health.js';
import { API_BASE_PATH, contract } from './index.js';

describe('health contract', () => {
  it('is served at GET /health under the versioned base path', () => {
    expect(API_BASE_PATH).toBe('/api/v1');
    expect(contract.health.check['~orpc'].route).toMatchObject({ method: 'GET', path: '/health' });
  });

  it('accepts a valid status', () => {
    expect(HealthStatusSchema.parse({ status: 'ok', uptimeSeconds: 12.5 })).toEqual({
      status: 'ok',
      uptimeSeconds: 12.5,
    });
  });

  it.each([
    { status: 'down', uptimeSeconds: 1 },
    { status: 'ok', uptimeSeconds: -1 },
    { status: 'ok' },
  ])('rejects %j', (value) => {
    expect(HealthStatusSchema.safeParse(value).success).toBe(false);
  });
});
