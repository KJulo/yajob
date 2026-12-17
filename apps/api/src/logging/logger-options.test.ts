import { describe, expect, it } from 'vitest';

import { createLoggerOptions } from './logger-options.js';

describe('createLoggerOptions', () => {
  it('writes JSON lines to stdout by default (the API)', () => {
    const { pinoHttp } = createLoggerOptions({ NODE_ENV: 'production', LOG_LEVEL: 'info' });

    expect(Array.isArray(pinoHttp)).toBe(true);
    const [options, stream] = pinoHttp as [{ level: string }, { fd: number }];
    expect(options.level).toBe('info');
    expect(stream.fd).toBe(1);
  });

  it('writes JSON lines to stderr for the CLI', () => {
    const { pinoHttp } = createLoggerOptions({ NODE_ENV: 'test', LOG_LEVEL: 'warn' }, 'stderr');

    const [options, stream] = pinoHttp as [{ level: string }, { fd: number }];
    expect(options.level).toBe('warn');
    expect(stream.fd).toBe(2);
  });

  it('uses a synchronous pretty stream for CLI development logs', () => {
    const { pinoHttp } = createLoggerOptions(
      { NODE_ENV: 'development', LOG_LEVEL: 'debug' },
      'stderr',
    );
    expect(Array.isArray(pinoHttp)).toBe(true);
    const [options, stream] = pinoHttp as [
      { level: string; transport?: unknown },
      { write: unknown },
    ];
    expect(options.level).toBe('debug');
    expect(options.transport).toBeUndefined();
    expect(stream.write).toBeTypeOf('function');
  });

  it('keeps the pretty worker transport for the API', () => {
    const { pinoHttp } = createLoggerOptions({ NODE_ENV: 'development', LOG_LEVEL: 'debug' });
    expect(pinoHttp).toMatchObject({
      transport: { target: 'pino-pretty', options: { destination: 1 } },
    });
  });

  it('redacts authorization and proxy-authorization headers', () => {
    const { pinoHttp } = createLoggerOptions({ NODE_ENV: 'production', LOG_LEVEL: 'info' });
    const [options] = pinoHttp as [{ redact: string[] }];
    expect(options.redact).toEqual(
      expect.arrayContaining(['req.headers.authorization', 'req.headers["proxy-authorization"]']),
    );
  });
});
