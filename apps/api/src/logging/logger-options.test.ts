import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Options as PinoHttpOptions } from 'pino-http';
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

  it('logs 2xx GET and HEAD health checks at debug and other requests at info or error', () => {
    const { pinoHttp } = createLoggerOptions({ NODE_ENV: 'production', LOG_LEVEL: 'info' });
    const [options] = pinoHttp as [PinoHttpOptions];
    const level = options.customLogLevel;
    expect(level).toBeTypeOf('function');

    const call = (method: string, url: string, statusCode: number, error?: Error) =>
      level?.({ method, url } as IncomingMessage, { statusCode } as ServerResponse, error);

    expect(call('GET', '/api/v1/health', 200)).toBe('debug');
    expect(call('GET', '/api/v1/health?probe=1', 200)).toBe('debug');
    expect(call('HEAD', '/api/v1/health', 200)).toBe('debug');
    expect(call('HEAD', '/api/v1/health?probe=1', 204)).toBe('debug');
    expect(call('POST', '/api/v1/health', 200)).toBe('info');
    expect(call('HEAD', '/api/v1/health', 401)).toBe('info');
    expect(call('HEAD', '/api/v1/health', 503)).toBe('error');
    expect(call('GET', '/api/v1/jobs', 200)).toBe('info');
    expect(call('HEAD', '/api/v1/jobs', 200)).toBe('info');
    expect(call('HEAD', '/api/v1/health', 200, new Error('boom'))).toBe('error');
  });
});
