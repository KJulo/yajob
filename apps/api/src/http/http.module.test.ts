import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { LoggerModule } from 'nestjs-pino';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { validateEnv } from '../config/env.js';
import { defaultUserAgent, GETONBRD_SOURCE_POLICY, HttpClient, HttpClientModule } from './index.js';

/** The module with the real, validated configuration (read from `process.env`). */
async function resolveClient(): Promise<HttpClient> {
  const moduleRef = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, validate: validateEnv }),
      LoggerModule.forRoot({ pinoHttp: { level: 'silent' } }),
      HttpClientModule,
    ],
  }).compile();
  return moduleRef.get(HttpClient);
}

describe('HttpClientModule', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('provides a client configured with the conservative default policy', async () => {
    const client = await resolveClient();

    expect(client.config).toEqual({
      userAgent: defaultUserAgent(),
      retryStatuses: [429, 500, 502, 503, 504],
      defaultPolicy: {
        minIntervalMs: 1000,
        jitterMs: 0,
        maxConcurrency: 1,
        rateLimitCooldownMs: 30_000,
        stopOn429: false,
        timeoutMs: 30_000,
        maxAttempts: 3,
        retryBaseDelayMs: 1000,
        retryMaxDelayMs: 60_000,
        maxRateLimitRetries: 1,
      },
      sourceOverrides: {},
    });
  });

  it('applies environment overrides on top of defaults and registered presets', async () => {
    const ua = 'YaJob/0.1.0 (+https://github.com/KJulo/yajob; ops@example.org)';
    vi.stubEnv('HTTP_USER_AGENT', ua);
    vi.stubEnv('HTTP_RETRY_STATUSES', '429, 503');
    vi.stubEnv('HTTP_JITTER_MS', '250');
    vi.stubEnv('HTTP_SOURCE_OVERRIDES', JSON.stringify({ getonbrd: { minIntervalMs: 750 } }));

    const client = await resolveClient();
    client.registerSource('getonbrd', GETONBRD_SOURCE_POLICY);

    expect(client.config.userAgent).toBe(ua);
    expect(client.config.retryStatuses).toEqual([429, 503]);
    expect(client.config.defaultPolicy.jitterMs).toBe(250);
    expect(client.policyFor('getonbrd')).toMatchObject({
      minIntervalMs: 750, // Override wins over GETONBRD_SOURCE_POLICY's 500 ms.
      rateLimitCooldownMs: 10_000, // From GETONBRD_SOURCE_POLICY.
    });
  });

  it('shares one client, so every user of a source shares its rate limiter', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, validate: validateEnv }),
        LoggerModule.forRoot({ pinoHttp: { level: 'silent' } }),
        HttpClientModule,
      ],
    }).compile();

    expect(moduleRef.get(HttpClient)).toBe(moduleRef.get(HttpClient));
  });
});
