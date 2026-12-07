import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { API_BASE_PATH, HealthStatusSchema } from '@yajob/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AppModule } from '../src/app.module.js';

// Boots the whole application (every module, the config validation and the logger) and calls it
// over HTTP on a random local port.
describe(`GET ${API_BASE_PATH}/health`, () => {
  let app: INestApplication;
  let baseUrl: string;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    // Same setup as `main.ts`.
    app.setGlobalPrefix(API_BASE_PATH);
    await app.listen(0, '127.0.0.1');
    baseUrl = await app.getUrl();
  });

  afterAll(async () => {
    await app.close();
  });

  it('reports that the API is up', async () => {
    const response = await fetch(`${baseUrl}${API_BASE_PATH}/health`);

    expect(response.status).toBe(200);
    const body = HealthStatusSchema.parse(await response.json());
    expect(body.status).toBe('ok');
    expect(body.uptimeSeconds).toBeGreaterThanOrEqual(0);
  });

  it('answers 404 outside the contract', async () => {
    const response = await fetch(`${baseUrl}${API_BASE_PATH}/does-not-exist`);

    expect(response.status).toBe(404);
  });
});
