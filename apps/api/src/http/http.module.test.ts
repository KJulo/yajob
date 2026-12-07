import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { LoggerModule } from 'nestjs-pino';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { validateEnv } from '../config/env.js';
import { defaultUserAgent, HttpClient, HttpClientModule } from './index.js';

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

  it('provides a client configured with the defaults derived from the source research', async () => {
    const client = await resolveClient();

    expect(client.config).toEqual({
      userAgent: defaultUserAgent(),
      timeoutMs: 30_000,
      maxAttempts: 3,
      retryBaseDelayMs: 1000,
      retryMaxDelayMs: 60_000,
      retryStatuses: [429, 500, 502, 503, 504],
      maxRateLimitRetries: 1,
      defaultSource: {
        minIntervalMs: 1000,
        jitterMs: 0,
        maxConcurrency: 1,
        rateLimitCooldownMs: 30_000,
      },
      sources: {
        getonbrd: {
          minIntervalMs: 500,
          jitterMs: 0,
          maxConcurrency: 1,
          rateLimitCooldownMs: 10_000,
        },
        linkedin: {
          minIntervalMs: 30_000,
          jitterMs: 10_000,
          maxConcurrency: 1,
          rateLimitCooldownMs: 300_000,
        },
      },
    });
  });

  it('applies the environment overrides', async () => {
    vi.stubEnv('HTTP_USER_AGENT', 'YaJob/custom (+https://example.com)');
    vi.stubEnv('HTTP_RETRY_STATUSES', '429, 503');
    vi.stubEnv('HTTP_GETONBRD_MIN_INTERVAL_MS', '750');
    vi.stubEnv('HTTP_DEFAULT_JITTER_MS', '250');

    const { config } = await resolveClient();

    expect(config.userAgent).toBe('YaJob/custom (+https://example.com)');
    expect(config.retryStatuses).toEqual([429, 503]);
    expect(config.sources.getonbrd?.minIntervalMs).toBe(750);
    expect(config.defaultSource.jitterMs).toBe(250);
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
