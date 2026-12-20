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
  HTTP_MIN_INTERVAL_MS: 1000,
  HTTP_JITTER_MS: 0,
  HTTP_MAX_CONCURRENCY: 1,
  HTTP_RATE_LIMIT_COOLDOWN_MS: 30_000,
  HTTP_SOURCE_OVERRIDES: {},
};

/** Defaults of the provider-specific variables. */
const PROVIDER_DEFAULTS = {
  LINKEDIN_MAX_PAGES: 10,
  LINKEDIN_FETCH_DETAIL: false,
};

describe('validateEnv', () => {
  it('applies the defaults when nothing is set', () => {
    expect(validateEnv({})).toEqual({
      NODE_ENV: 'development',
      HOST: '127.0.0.1',
      ALLOWED_HOSTS: [],
      ALLOWED_ORIGINS: [],
      PORT: 3001,
      LOG_LEVEL: 'info',
      DATABASE_URL: 'file:./data/yajob.db',
      ENABLED_JOB_SOURCES: null,
      FOLLOW_UP_DAYS: 7,
      ...HTTP_DEFAULTS,
      ...PROVIDER_DEFAULTS,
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
        ENABLED_JOB_SOURCES: 'getonbrd',
        FOLLOW_UP_DAYS: '14',
        LINKEDIN_MAX_PAGES: '5',
        LINKEDIN_FETCH_DETAIL: 'true',
      }),
    ).toEqual({
      NODE_ENV: 'production',
      HOST: '0.0.0.0',
      ALLOWED_HOSTS: [],
      ALLOWED_ORIGINS: [],
      PORT: 8080,
      LOG_LEVEL: 'debug',
      DATABASE_URL: 'file:/var/lib/yajob/yajob.db',
      ENABLED_JOB_SOURCES: ['getonbrd'],
      FOLLOW_UP_DAYS: 14,
      ...HTTP_DEFAULTS,
      LINKEDIN_MAX_PAGES: 5,
      LINKEDIN_FETCH_DETAIL: true,
    });
  });

  it.each(['::1', 'localhost', 'yajob.internal'])('accepts %s as HOST', (host) => {
    expect(validateEnv({ HOST: host }).HOST).toBe(host);
  });

  it('parses and validates additional allowed hosts', () => {
    expect(validateEnv({ ALLOWED_HOSTS: ' api.local, ::1, 192.168.1.2 ' }).ALLOWED_HOSTS).toEqual([
      'api.local',
      '::1',
      '192.168.1.2',
    ]);
    for (const value of ['api.local:3001', 'https://api.local', '*', '0.0.0.0', '::'])
      expect(() => validateEnv({ ALLOWED_HOSTS: value })).toThrow();
  });

  it.each([
    '0',
    '0x0',
    '00.0.0.0',
    '0.0',
    '0.0.0.0',
    '::',
    '0:0:0:0:0:0:0:0',
    '::0',
    '::ffff:0.0.0.0',
    '::ffff:0:0',
    '999.1',
  ])('rejects normalized invalid host %s', (host) => {
    expect(() => validateEnv({ ALLOWED_HOSTS: host })).toThrow(host);
  });

  it('normalizes allowed hosts and origins', () => {
    expect(
      validateEnv({
        ALLOWED_HOSTS: 'EXAMPLE.COM, 127.1',
        ALLOWED_ORIGINS: ' HTTP://Example.com:80/, https://example.com:444 ',
      }),
    ).toMatchObject({
      ALLOWED_HOSTS: ['example.com', '127.0.0.1'],
      ALLOWED_ORIGINS: ['http://example.com', 'https://example.com:444'],
    });
  });

  it.each([
    '*',
    'null',
    'http://*.example.com',
    'http://0',
    'http://[::]',
    'http://[::ffff:0.0.0.0]',
    'ftp://example.com',
    'http://user@example.com',
    'http://example.com/path',
    'http://example.com?',
    'http://example.com#x',
  ])('rejects invalid origin %s', (origin) => {
    expect(() => validateEnv({ ALLOWED_ORIGINS: origin })).toThrow(origin);
  });

  it.each([
    'file:./data/yajob.db',
    'file:../yajob.db',
    'file:/var/lib/yajob/yajob.db',
    'file::memory:',
  ])('accepts DATABASE_URL=%s', (url) => {
    expect(validateEnv({ DATABASE_URL: url }).DATABASE_URL).toBe(url);
  });

  it('reads the HTTP client settings and source overrides', () => {
    expect(
      validateEnv({
        HTTP_USER_AGENT: ' YaJob/0.1.0 (+https://github.com/KJulo/yajob; contact@example.org) ',
        HTTP_TIMEOUT_MS: '10000',
        HTTP_RETRY_STATUSES: '429,503, 504',
        HTTP_MIN_INTERVAL_MS: '2000',
        HTTP_SOURCE_OVERRIDES: JSON.stringify({
          linkedin: { minIntervalMs: 60_000, stopOn429: true },
          getonbrd: { maxConcurrency: 2 },
        }),
      }),
    ).toMatchObject({
      HTTP_USER_AGENT: 'YaJob/0.1.0 (+https://github.com/KJulo/yajob; contact@example.org)',
      HTTP_TIMEOUT_MS: 10_000,
      HTTP_RETRY_STATUSES: [429, 503, 504],
      HTTP_MIN_INTERVAL_MS: 2000,
      HTTP_SOURCE_OVERRIDES: {
        linkedin: { minIntervalMs: 60_000, stopOn429: true },
        getonbrd: { maxConcurrency: 2 },
      },
    });
  });

  it.each([
    'YaJob/0.1.0 (+https://github.com/KJulo/yajob)',
    'YaJob/1.2.3-rc.1 (+https://github.com/KJulo/yajob)',
    'YaJob/0.1.0 (+https://github.com/KJulo/yajob; ops@example.org)',
    'YaJob/0.1.0 (+https://github.com/KJulo/yajob; https://ops.example.org/bot)',
  ])('accepts honest HTTP_USER_AGENT=%s and Node Headers can encode it', (ua) => {
    const parsed = validateEnv({ HTTP_USER_AGENT: ua }).HTTP_USER_AGENT;
    expect(parsed).toBe(ua);
    expect(new Headers({ 'user-agent': parsed ?? '' }).get('user-agent')).toBe(ua);
  });

  it('treats blank HTTP_SOURCE_OVERRIDES as an empty object', () => {
    expect(validateEnv({ HTTP_SOURCE_OVERRIDES: '   ' }).HTTP_SOURCE_OVERRIDES).toEqual({});
  });

  it.each([
    ['getonbrd,linkedin', ['getonbrd', 'linkedin']],
    [' getonbrd , linkedin ,', ['getonbrd', 'linkedin']],
    ['linkedin,linkedin', ['linkedin']],
    ['', null],
    [' , ', null],
  ])('parses ENABLED_JOB_SOURCES=%j', (value, expected) => {
    expect(validateEnv({ ENABLED_JOB_SOURCES: value }).ENABLED_JOB_SOURCES).toEqual(expected);
  });

  it.each([
    '127.0.0.1',
    '0.0.0.0',
    '192.168.1.10',
    '::1',
    '[::1]',
    '::',
    '[::]',
    'fe80::1',
    '[fe80::1]',
    '::ffff:127.0.0.1',
    '[::ffff:127.0.0.1]',
  ])('accepts %s as PUBLISH_ADDRESS', (address) => {
    expect(validateEnv({ PUBLISH_ADDRESS: address }).PUBLISH_ADDRESS).toBe(address);
  });

  it.each([
    '',
    '   ',
    'localhost',
    'example.com',
    '[127.0.0.1]',
    '[::1',
    '::1]',
    '[]',
    '127.0.0.1:3001',
    '[::1]:3001',
    'http://127.0.0.1',
    ' 127.0.0.1 ',
  ])('rejects invalid PUBLISH_ADDRESS=%j', (address) => {
    expect(() => validateEnv({ PUBLISH_ADDRESS: address })).toThrow(
      /^Invalid environment configuration:[\s\S]*PUBLISH_ADDRESS/,
    );
  });

  it('accepts AUTH_USERNAME and AUTH_PASSWORD verbatim without trimming', () => {
    const parsed = validateEnv({
      AUTH_USERNAME: ' alíce ',
      AUTH_PASSWORD: ' p@ss:wörd:🔑 ',
    });
    expect(parsed.AUTH_USERNAME).toBe(' alíce ');
    expect(parsed.AUTH_PASSWORD).toBe(' p@ss:wörd:🔑 ');
  });

  it('requires AUTH_USERNAME and AUTH_PASSWORD together without leaking values', () => {
    const userSecret = 'super-secret-user-sentinel';
    const passSecret = 'super-secret-pass-sentinel';

    for (const [input, expectedVar] of [
      [{ AUTH_USERNAME: userSecret }, 'AUTH_PASSWORD'],
      [{ AUTH_PASSWORD: passSecret }, 'AUTH_USERNAME'],
      [{ AUTH_USERNAME: '', AUTH_PASSWORD: passSecret }, 'AUTH_USERNAME'],
      [{ AUTH_USERNAME: '   ', AUTH_PASSWORD: passSecret }, 'AUTH_USERNAME'],
      [{ AUTH_USERNAME: userSecret, AUTH_PASSWORD: '' }, 'AUTH_PASSWORD'],
      [{ AUTH_USERNAME: userSecret, AUTH_PASSWORD: '   ' }, 'AUTH_PASSWORD'],
      [{ AUTH_USERNAME: `${userSecret}:bad`, AUTH_PASSWORD: passSecret }, 'AUTH_USERNAME'],
      [{ AUTH_USERNAME: `${userSecret}\n`, AUTH_PASSWORD: passSecret }, 'AUTH_USERNAME'],
      [{ AUTH_USERNAME: `${userSecret}\r`, AUTH_PASSWORD: passSecret }, 'AUTH_USERNAME'],
      [{ AUTH_USERNAME: `${userSecret}\0`, AUTH_PASSWORD: passSecret }, 'AUTH_USERNAME'],
      [{ AUTH_USERNAME: `${userSecret}\t`, AUTH_PASSWORD: passSecret }, 'AUTH_USERNAME'],
      [{ AUTH_USERNAME: `${userSecret}\u007f`, AUTH_PASSWORD: passSecret }, 'AUTH_USERNAME'],
      [{ AUTH_USERNAME: `${userSecret}\u0085`, AUTH_PASSWORD: passSecret }, 'AUTH_USERNAME'],
      [{ AUTH_USERNAME: userSecret, AUTH_PASSWORD: `${passSecret}\n` }, 'AUTH_PASSWORD'],
      [{ AUTH_USERNAME: userSecret, AUTH_PASSWORD: `${passSecret}\r` }, 'AUTH_PASSWORD'],
      [{ AUTH_USERNAME: userSecret, AUTH_PASSWORD: `${passSecret}\0` }, 'AUTH_PASSWORD'],
      [{ AUTH_USERNAME: userSecret, AUTH_PASSWORD: `${passSecret}\t` }, 'AUTH_PASSWORD'],
      [{ AUTH_USERNAME: userSecret, AUTH_PASSWORD: `${passSecret}\u007f` }, 'AUTH_PASSWORD'],
      [{ AUTH_USERNAME: userSecret, AUTH_PASSWORD: `${passSecret}\u0085` }, 'AUTH_PASSWORD'],
    ] as const) {
      let caught: unknown;
      try {
        validateEnv(input);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(Error);
      const message = (caught as Error).message;
      expect(message).toContain(expectedVar);
      expect(message).not.toContain(userSecret);
      expect(message).not.toContain(passSecret);
    }
  });

  it('validates AUTH_EXPECTED against AUTH_USERNAME and AUTH_PASSWORD', () => {
    // Unset and empty both allow running without credentials.
    expect(validateEnv({}).AUTH_EXPECTED).toBeUndefined();
    expect(validateEnv({ AUTH_EXPECTED: '' }).AUTH_EXPECTED).toBe('');

    // Non-empty with both credentials passes.
    expect(
      validateEnv({
        AUTH_EXPECTED: 'yesyes',
        AUTH_USERNAME: 'alice',
        AUTH_PASSWORD: 'secret',
      }),
    ).toMatchObject({
      AUTH_EXPECTED: 'yesyes',
      AUTH_USERNAME: 'alice',
      AUTH_PASSWORD: 'secret',
    });

    // Non-empty with neither credential fails with guidance pointing to root .env.
    expect(() => validateEnv({ AUTH_EXPECTED: 'yesyes' })).toThrow(
      /AUTH_EXPECTED[\s\S]*\.env|Compose saw credentials[\s\S]*\.env/,
    );

    // Non-empty with only one credential reports the existing pair error (not the missing-both error).
    for (const [input, missingVar] of [
      [{ AUTH_EXPECTED: 'yes', AUTH_USERNAME: 'alice' }, 'AUTH_PASSWORD'],
      [{ AUTH_EXPECTED: 'yes', AUTH_PASSWORD: 'secret' }, 'AUTH_USERNAME'],
    ] as const) {
      let caught: unknown;
      try {
        validateEnv(input);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(Error);
      const message = (caught as Error).message;
      expect(message).toContain(missingVar);
      expect(message).not.toContain('AUTH_EXPECTED');
    }
  });

  it('reports credential pair and AUTH_EXPECTED problems alongside unrelated invalid variables', () => {
    const userSecret = 'combo-secret-user-sentinel';
    const passSecret = 'combo-secret-pass-sentinel';

    for (const [input, expectedMessages] of [
      [
        { PORT: 'abc', AUTH_USERNAME: userSecret },
        ['PORT', 'AUTH_PASSWORD must be set when AUTH_USERNAME is set'],
      ],
      [
        { LOG_LEVEL: 'verbose', AUTH_PASSWORD: passSecret },
        ['LOG_LEVEL', 'AUTH_USERNAME must be set when AUTH_PASSWORD is set'],
      ],
      [
        { PORT: 'abc', AUTH_EXPECTED: 'yesyes' },
        ['PORT', 'AUTH_EXPECTED', 'Docker Compose saw credentials'],
      ],
      [
        { PORT: 'abc', AUTH_USERNAME: `${userSecret}:bad` },
        [
          'PORT',
          'AUTH_USERNAME must not contain ":"',
          'AUTH_PASSWORD must be set when AUTH_USERNAME is set',
        ],
      ],
    ] as const) {
      let caught: unknown;
      try {
        validateEnv(input);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(Error);
      const message = (caught as Error).message;
      for (const expected of expectedMessages) {
        expect(message).toContain(expected);
      }
      expect(message).not.toContain(userSecret);
      expect(message).not.toContain(passSecret);
    }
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
    ['ENABLED_JOB_SOURCES', 'GetOnBrd'],
    ['ENABLED_JOB_SOURCES', 'getonbrd,*'],
    ['HTTP_USER_AGENT', ''],
    ['HTTP_USER_AGENT', '   '],
    ['HTTP_USER_AGENT', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0'],
    ['HTTP_USER_AGENT', 'Chrome/131.0.0.0'],
    ['HTTP_USER_AGENT', 'curl/8.7.1'],
    ['HTTP_USER_AGENT', 'YaJob/0.1.0'],
    ['HTTP_USER_AGENT', 'YaJob/0.1.0 (+https://example.com)'],
    ['HTTP_USER_AGENT', 'YaJob/0.1.0 (+https://github.com/KJulo/yajob) Chrome/131.0'],
    ['HTTP_USER_AGENT', 'YaJob/0.1.0 (+https://github.com/KJulo/yajob;   )'],
    ['HTTP_USER_AGENT', 'YaJob/0.1.0 (+https://github.com/KJulo/yajob; ops@example.org 🚀)'],
    ['HTTP_USER_AGENT', 'YaJob/0.1.0 (+https://github.com/KJulo/yajob; €)'],
    ['HTTP_USER_AGENT', 'YaJob/0.1.0 (+https://github.com/KJulo/yajob; a\u2028b)'],
    ['HTTP_USER_AGENT', 'YaJob/0.1.0 (+https://github.com/KJulo/yajob; café@example.org)'],
    ['FOLLOW_UP_DAYS', '0'],
    ['FOLLOW_UP_DAYS', '366'],
    ['HTTP_TIMEOUT_MS', ''],
    ['HTTP_TIMEOUT_MS', '0'],
    ['HTTP_MAX_ATTEMPTS', ''],
    ['HTTP_MAX_ATTEMPTS', '0'],
    ['HTTP_RETRY_BASE_DELAY_MS', ''],
    ['HTTP_RETRY_BASE_DELAY_MS', '-1'],
    ['HTTP_RETRY_MAX_DELAY_MS', ''],
    ['HTTP_RETRY_MAX_DELAY_MS', '   '],
    ['HTTP_MAX_RATE_LIMIT_RETRIES', ''],
    ['HTTP_MAX_RATE_LIMIT_RETRIES', '   '],
    ['HTTP_RETRY_STATUSES', '404'],
    ['HTTP_RETRY_STATUSES', '429,abc'],
    ['HTTP_MIN_INTERVAL_MS', ''],
    ['HTTP_MIN_INTERVAL_MS', '   '],
    ['HTTP_MIN_INTERVAL_MS', '1.5'],
    ['HTTP_JITTER_MS', ''],
    ['HTTP_MAX_CONCURRENCY', ''],
    ['HTTP_MAX_CONCURRENCY', '0'],
    ['HTTP_RATE_LIMIT_COOLDOWN_MS', ''],
    ['HTTP_RATE_LIMIT_COOLDOWN_MS', '   '],
    ['HTTP_RATE_LIMIT_COOLDOWN_MS', '86400001'],
    ['HTTP_SOURCE_OVERRIDES', 'not-json'],
    ['HTTP_SOURCE_OVERRIDES', '[]'],
    ['HTTP_SOURCE_OVERRIDES', '{"Bad_Key":{}}'],
    ['HTTP_SOURCE_OVERRIDES', '{"__proto__":{"minIntervalMs":0}}'],
    ['HTTP_SOURCE_OVERRIDES', '{"linkedin":{"unknownField":1}}'],
    ['HTTP_SOURCE_OVERRIDES', '{"getonbrd":{"minIntervalMs":1.5}}'],
    ['HTTP_SOURCE_OVERRIDES', '{"linkedin":{"maxConcurrency":0}}'],
    ['HTTP_SOURCE_OVERRIDES', '{"linkedin":{"stopOn429":"yes"}}'],
    ['LINKEDIN_MAX_PAGES', ''],
    ['LINKEDIN_MAX_PAGES', '0'],
    ['LINKEDIN_MAX_PAGES', '101'],
    ['LINKEDIN_MAX_PAGES', '2.5'],
    ['LINKEDIN_FETCH_DETAIL', ''],
    ['LINKEDIN_FETCH_DETAIL', 'yes'],
    ['LINKEDIN_FETCH_DETAIL', '1'],
  ])('rejects %s=%s', (name, value) => {
    expect(() => validateEnv({ [name]: value })).toThrow(
      new RegExp(`^Invalid environment configuration:[\\s\\S]*${name}`),
    );
  });
});
