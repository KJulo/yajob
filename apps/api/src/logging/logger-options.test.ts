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

  it('sends pretty development logs to the chosen destination', () => {
    const { pinoHttp } = createLoggerOptions(
      { NODE_ENV: 'development', LOG_LEVEL: 'debug' },
      'stderr',
    );

    expect(pinoHttp).toMatchObject({
      level: 'debug',
      transport: { target: 'pino-pretty', options: { destination: 2 } },
    });
  });
});
