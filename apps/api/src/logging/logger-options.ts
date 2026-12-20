import { API_BASE_PATH } from '@yajob/shared';
import type { Params } from 'nestjs-pino';
import { pino } from 'pino';
import type { Options as PinoHttpOptions } from 'pino-http';
import pinoPretty from 'pino-pretty';

import type { Env } from '../config/env.js';

const HEALTH_PATH = `${API_BASE_PATH}/health`;

/**
 * Where log lines go. The API logs to stdout; the CLI logs to stderr so that stdout only carries
 * the command's output (a table, an export) and can be piped.
 */
export type LogDestination = 'stdout' | 'stderr';

const FILE_DESCRIPTORS: Record<LogDestination, number> = { stdout: 1, stderr: 2 };

/**
 * Options for `nestjs-pino`: JSON lines in production (and tests), human-readable output in
 * development.
 */
export function createLoggerOptions(
  env: Pick<Env, 'NODE_ENV' | 'LOG_LEVEL'>,
  destination: LogDestination = 'stdout',
  logFile?: string,
): Params {
  const pretty = env.NODE_ENV === 'development';
  const dest: number | string = logFile ?? FILE_DESCRIPTORS[destination];
  const options: PinoHttpOptions = {
    level: env.LOG_LEVEL,
    redact: [
      'req.headers.authorization',
      'req.headers["proxy-authorization"]',
      'req.headers.cookie',
      'res.headers["set-cookie"]',
    ],
    // Failed requests are logged at error and the rest at info, except successful (2xx) health
    // checks: container healthchecks poll them, so they go to debug instead of flooding the logs.
    customLogLevel: (req, res, error) => {
      if (error !== undefined || res.statusCode >= 500) return 'error';
      const isHealthCheck =
        (req.method === 'GET' || req.method === 'HEAD') && req.url?.split('?')[0] === HEALTH_PATH;
      if (isHealthCheck && res.statusCode >= 200 && res.statusCode < 300) return 'debug';
      return 'info';
    },
    ...(pretty &&
      destination !== 'stderr' && {
        transport: {
          target: 'pino-pretty',
          options: {
            singleLine: true,
            translateTime: 'SYS:HH:MM:ss.l',
            ignore: 'pid,hostname',
            destination: dest,
          },
        },
      }),
  };
  // The API keeps its worker transport; the short-lived CLI writes synchronously.
  if (pretty && destination !== 'stderr') return { pinoHttp: options };
  const stream =
    pretty && destination === 'stderr'
      ? pinoPretty({
          destination: dest,
          sync: true,
          singleLine: true,
          translateTime: 'SYS:HH:MM:ss.l',
          ignore: 'pid,hostname',
        })
      : pino.destination({ dest, sync: true });
  return { pinoHttp: [options, stream] };
}
