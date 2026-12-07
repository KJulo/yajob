import { describe, expect, it } from 'vitest';

import { validateEnv } from './env.js';

describe('validateEnv', () => {
  it('applies the defaults when nothing is set', () => {
    expect(validateEnv({})).toEqual({
      NODE_ENV: 'development',
      HOST: '127.0.0.1',
      PORT: 3001,
      LOG_LEVEL: 'info',
    });
  });

  it('accepts valid values and coerces the port', () => {
    expect(
      validateEnv({ NODE_ENV: 'production', HOST: '0.0.0.0', PORT: '8080', LOG_LEVEL: 'debug' }),
    ).toEqual({ NODE_ENV: 'production', HOST: '0.0.0.0', PORT: 8080, LOG_LEVEL: 'debug' });
  });

  it.each(['::1', 'localhost', 'yajob.internal'])('accepts %s as HOST', (host) => {
    expect(validateEnv({ HOST: host }).HOST).toBe(host);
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
  ])('rejects %s=%s', (name, value) => {
    expect(() => validateEnv({ [name]: value })).toThrow(
      new RegExp(`^Invalid environment configuration:[\\s\\S]*${name}`),
    );
  });
});
