import { describe, expect, it } from 'vitest';

import { validateEnv } from './env.js';

/** Defaults of the outbound HTTP client's variables. */
const HTTP_DEFAULTS = {
  HTTP_TIMEOUT_MS: 30_000,
  HTTP_MAX_ATTEMPTS: 3,
  HTTP_RETRY_BASE_DELAY_MS: 1000,
  HTTP_RETRY_MAX_DELAY_MS: 60_000,
  HTTP_RETRY_STATUSES: [429, 500, 502, 503, 504],
  HTTP_MAX_RATE_LIMIT_RETRIES: 1,
  HTTP_DEFAULT_MIN_INTERVAL_MS: 1000,
  HTTP_DEFAULT_JITTER_MS: 0,
  HTTP_DEFAULT_MAX_CONCURRENCY: 1,
  HTTP_DEFAULT_RATE_LIMIT_COOLDOWN_MS: 30_000,
  HTTP_GETONBRD_MIN_INTERVAL_MS: 500,
  HTTP_GETONBRD_JITTER_MS: 0,
  HTTP_GETONBRD_MAX_CONCURRENCY: 1,
  HTTP_GETONBRD_RATE_LIMIT_COOLDOWN_MS: 10_000,
  HTTP_LINKEDIN_MIN_INTERVAL_MS: 30_000,
  HTTP_LINKEDIN_JITTER_MS: 10_000,
  HTTP_LINKEDIN_MAX_CONCURRENCY: 1,
  HTTP_LINKEDIN_RATE_LIMIT_COOLDOWN_MS: 300_000,
};

describe('validateEnv', () => {
  it('applies the defaults when nothing is set', () => {
    expect(validateEnv({})).toEqual({
      NODE_ENV: 'development',
      HOST: '127.0.0.1',
      PORT: 3001,
      LOG_LEVEL: 'info',
      DATABASE_URL: 'file:./data/yajob.db',
      ...HTTP_DEFAULTS,
    });
  });

  it('accepts valid values and coerces the port', () => {
    expect(
      validateEnv({
        NODE_ENV: 'production',
        HOST: '0.0.0.0',
        PORT: '8080',
        LOG_LEVEL: 'debug',
        DATABASE_URL: 'file:/var/lib/yajob/yajob.db',
      }),
    ).toEqual({
      NODE_ENV: 'production',
      HOST: '0.0.0.0',
      PORT: 8080,
      LOG_LEVEL: 'debug',
      DATABASE_URL: 'file:/var/lib/yajob/yajob.db',
      ...HTTP_DEFAULTS,
    });
  });

  it.each(['::1', 'localhost', 'yajob.internal'])('accepts %s as HOST', (host) => {
    expect(validateEnv({ HOST: host }).HOST).toBe(host);
  });

  it.each([
    'file:./data/yajob.db',
    'file:../yajob.db',
    'file:/var/lib/yajob/yajob.db',
    'file::memory:',
  ])('accepts DATABASE_URL=%s', (url) => {
    expect(validateEnv({ DATABASE_URL: url }).DATABASE_URL).toBe(url);
  });

  it('reads the HTTP client settings', () => {
    expect(
      validateEnv({
        HTTP_USER_AGENT: ' YaJob/1.0 (+https://example.com) ',
        HTTP_TIMEOUT_MS: '10000',
        HTTP_RETRY_STATUSES: '429,503, 504',
        HTTP_LINKEDIN_MIN_INTERVAL_MS: '60000',
      }),
    ).toMatchObject({
      HTTP_USER_AGENT: 'YaJob/1.0 (+https://example.com)',
      HTTP_TIMEOUT_MS: 10_000,
      HTTP_RETRY_STATUSES: [429, 503, 504],
      HTTP_LINKEDIN_MIN_INTERVAL_MS: 60_000,
    });
  });

  it('ignores variables it does not know', () => {
    expect(validateEnv({ PATH: '/usr/bin' })).not.toHaveProperty('PATH');
  });

  it.each([
    ['NODE_ENV', 'staging'],
    ['HOST', 'not a host!'],
    ['PORT', 'abc'],
    ['PORT', '0'],
    ['PORT', '65536'],
    ['PORT', '80.5'],
    ['LOG_LEVEL', 'verbose'],
    ['DATABASE_URL', 'file:'],
    ['DATABASE_URL', 'file:   '],
    ['DATABASE_URL', 'file:./yajob.db?connection_limit=1'],
    ['DATABASE_URL', 'postgresql://localhost/yajob'],
    ['DATABASE_URL', './yajob.db'],
    ['HTTP_USER_AGENT', ''],
    ['HTTP_USER_AGENT', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0'],
    ['HTTP_TIMEOUT_MS', '0'],
    ['HTTP_MAX_ATTEMPTS', '0'],
    ['HTTP_RETRY_BASE_DELAY_MS', '-1'],
    ['HTTP_RETRY_STATUSES', '404'],
    ['HTTP_RETRY_STATUSES', '429,abc'],
    ['HTTP_GETONBRD_MIN_INTERVAL_MS', '1.5'],
    ['HTTP_LINKEDIN_MAX_CONCURRENCY', '0'],
  ])('rejects %s=%s', (name, value) => {
    expect(() => validateEnv({ [name]: value })).toThrow(
      new RegExp(`^Invalid environment configuration:[\\s\\S]*${name}`),
    );
  });
});
