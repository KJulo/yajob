import { API_BASE_PATH } from '@yajob/shared';
import type { Params } from 'nestjs-pino';

import type { Env } from '../config/env.js';

const HEALTH_PATH = `${API_BASE_PATH}/health`;

/**
 * Options for `nestjs-pino`: JSON lines in production (and tests), human-readable output in
 * development.
 */
export function createLoggerOptions(env: Pick<Env, 'NODE_ENV' | 'LOG_LEVEL'>): Params {
  const pretty = env.NODE_ENV === 'development';
  return {
    pinoHttp: {
      level: env.LOG_LEVEL,
      redact: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]'],
      // Failed requests are logged at error and the rest at info, except successful (2xx) health
      // checks: container healthchecks poll them, so they go to debug instead of flooding the logs.
      customLogLevel: (req, res, error) => {
        if (error !== undefined || res.statusCode >= 500) return 'error';
        const isHealthCheck = req.method === 'GET' && req.url?.split('?')[0] === HEALTH_PATH;
        if (isHealthCheck && res.statusCode >= 200 && res.statusCode < 300) return 'debug';
        return 'info';
      },
      ...(pretty && {
        transport: {
          target: 'pino-pretty',
          options: { singleLine: true, translateTime: 'SYS:HH:MM:ss.l', ignore: 'pid,hostname' },
        },
      }),
    },
  };
}
