import { describe, expect, it } from 'vitest';

import { isLoopbackHost, shouldWarnUnauthenticatedExposure } from './host.js';

describe('isLoopbackHost', () => {
  it.each([
    'localhost',
    'LOCALHOST',
    'LocalHost',
    '127.0.0.1',
    '127.0.0.0',
    '127.255.255.255',
    '127.42.1.9',
    '::1',
    '[::1]',
    '0:0:0:0:0:0:0:1',
    '0000:0000:0000:0000:0000:0000:0000:0001',
    '::ffff:127.0.0.1',
    '[::ffff:127.0.0.1]',
    '::ffff:127.0.0.0',
    '::ffff:127.255.255.255',
    '::ffff:7f00:1',
    '::ffff:7fff:ffff',
    '::FFFF:127.0.0.1',
    '0:0:0:0:0:ffff:127.0.0.1',
  ])('treats %s as loopback', (host) => {
    expect(isLoopbackHost(host)).toBe(true);
  });

  it.each([
    '0.0.0.0',
    '::',
    '[::]',
    '192.168.1.10',
    '10.0.0.1',
    '126.255.255.255',
    '128.0.0.1',
    '::ffff:128.0.0.1',
    '::ffff:126.255.255.255',
    '::ffff:0.0.0.0',
    '::127.0.0.1',
    'fe80::1',
    '[fe80::1]',
    'api.local',
    'localhost.evil.com',
    '127.example.com',
    '[127.0.0.1]',
    '',
  ])('treats %s as non-loopback', (host) => {
    expect(isLoopbackHost(host)).toBe(false);
  });
});

describe('shouldWarnUnauthenticatedExposure', () => {
  it('never warns when credentials are configured', () => {
    expect(
      shouldWarnUnauthenticatedExposure({
        HOST: '0.0.0.0',
        PUBLISH_ADDRESS: '0.0.0.0',
        AUTH_USERNAME: 'alice',
        AUTH_PASSWORD: 'secret',
      }),
    ).toBe(false);
  });

  it('uses PUBLISH_ADDRESS when set, overriding HOST', () => {
    expect(
      shouldWarnUnauthenticatedExposure({
        HOST: '0.0.0.0',
        PUBLISH_ADDRESS: '127.0.0.1',
      }),
    ).toBe(false);
    expect(
      shouldWarnUnauthenticatedExposure({
        HOST: '0.0.0.0',
        PUBLISH_ADDRESS: '[::1]',
      }),
    ).toBe(false);
    expect(
      shouldWarnUnauthenticatedExposure({
        HOST: '0.0.0.0',
        PUBLISH_ADDRESS: '[::ffff:127.0.0.1]',
      }),
    ).toBe(false);
    expect(
      shouldWarnUnauthenticatedExposure({
        HOST: '127.0.0.1',
        PUBLISH_ADDRESS: '0.0.0.0',
      }),
    ).toBe(true);
    expect(
      shouldWarnUnauthenticatedExposure({
        HOST: '127.0.0.1',
        PUBLISH_ADDRESS: '[::]',
      }),
    ).toBe(true);
    expect(
      shouldWarnUnauthenticatedExposure({
        HOST: '0.0.0.0',
        PUBLISH_ADDRESS: '192.168.1.50',
      }),
    ).toBe(true);
  });

  it('falls back to HOST when PUBLISH_ADDRESS is unset', () => {
    expect(shouldWarnUnauthenticatedExposure({ HOST: '127.0.0.1' })).toBe(false);
    expect(shouldWarnUnauthenticatedExposure({ HOST: 'localhost' })).toBe(false);
    expect(shouldWarnUnauthenticatedExposure({ HOST: '::1' })).toBe(false);
    expect(shouldWarnUnauthenticatedExposure({ HOST: '::ffff:127.0.0.1' })).toBe(false);
    expect(shouldWarnUnauthenticatedExposure({ HOST: '0.0.0.0' })).toBe(true);
    expect(shouldWarnUnauthenticatedExposure({ HOST: '::' })).toBe(true);
    expect(shouldWarnUnauthenticatedExposure({ HOST: 'api.local' })).toBe(true);
  });
});
