import { describe, expect, it } from 'vitest';

import { validateEnv } from './env.js';

describe('validateEnv', () => {
  it('applies the defaults when nothing is set', () => {
    expect(validateEnv({})).toEqual({
      NODE_ENV: 'development',
      HOST: '127.0.0.1',
      PORT: 3001,
      LOG_LEVEL: 'info',
      DATABASE_URL: 'file:./data/yajob.db',
      ENABLED_JOB_SOURCES: null,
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
      }),
    ).toEqual({
      NODE_ENV: 'production',
      HOST: '0.0.0.0',
      PORT: 8080,
      LOG_LEVEL: 'debug',
      DATABASE_URL: 'file:/var/lib/yajob/yajob.db',
      ENABLED_JOB_SOURCES: ['getonbrd'],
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

  it.each([
    ['getonbrd,linkedin', ['getonbrd', 'linkedin']],
    [' getonbrd , linkedin ,', ['getonbrd', 'linkedin']],
    ['linkedin,linkedin', ['linkedin']],
    ['', null],
    [' , ', null],
  ])('parses ENABLED_JOB_SOURCES=%j', (value, expected) => {
    expect(validateEnv({ ENABLED_JOB_SOURCES: value }).ENABLED_JOB_SOURCES).toEqual(expected);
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
  ])('rejects %s=%s', (name, value) => {
    expect(() => validateEnv({ [name]: value })).toThrow(
      new RegExp(`^Invalid environment configuration:[\\s\\S]*${name}`),
    );
  });
});
