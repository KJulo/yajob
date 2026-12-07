import { z } from 'zod';

import { DEFAULT_DATABASE_URL, sqliteUrlProblem } from './database-url.js';

/**
 * Environment variables the API reads. Every variable has a default, so the API runs with zero
 * configuration; `.env.example` documents them. Invalid values stop the API at startup.
 */
export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  /**
   * Interface to listen on. `127.0.0.1` keeps the API reachable from this machine only; set
   * `0.0.0.0` (or a specific address) to opt in to your network.
   */
  HOST: z
    .union([z.ipv4(), z.ipv6(), z.hostname()], { error: 'Must be an IP address or a hostname' })
    .default('127.0.0.1'),
  PORT: z.coerce.number({ error: 'Must be a port number' }).int().min(1).max(65_535).default(3001),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  /**
   * SQLite database, as `file:<path>`. A relative path is resolved against `apps/api`, not the
   * working directory. The default keeps the data in `apps/api/data/yajob.db`.
   */
  DATABASE_URL: z
    .string()
    .superRefine((url, context) => {
      const problem = sqliteUrlProblem(url);
      if (problem !== null) {
        context.addIssue({ code: 'custom', message: problem });
      }
    })
    .default(DEFAULT_DATABASE_URL),
});

export type Env = z.infer<typeof envSchema>;

/**
 * `validate` function for `ConfigModule.forRoot`. Throwing here aborts the bootstrap, so a
 * missing or invalid variable fails fast with a readable list of problems.
 */
export function validateEnv(config: Record<string, unknown>): Env {
  const result = envSchema.safeParse(config);
  if (!result.success) {
    throw new Error(`Invalid environment configuration:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}
