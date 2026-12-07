import { type JobSource, JobSourceSchema } from '@yajob/shared';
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
  /**
   * Job sources to enable, as a comma-separated list of source ids (`getonbrd,linkedin`). Unset
   * (or empty) enables every registered source except the opt-in restricted ones. Setting it enables
   * exactly the listed sources, so naming a restricted source here is how the user opts in to it.
   * There is deliberately no wildcard. Unknown ids stop the API at startup (see the provider
   * registry). Parsed to `null` when unset.
   */
  ENABLED_JOB_SOURCES: z
    .string()
    .optional()
    .transform((value, context): JobSource[] | null => {
      const ids = (value ?? '')
        .split(',')
        .map((id) => id.trim())
        .filter((id) => id !== '');
      if (ids.length === 0) {
        return null;
      }
      const sources = new Set<JobSource>();
      for (const id of ids) {
        const result = JobSourceSchema.safeParse(id);
        if (result.success) {
          sources.add(result.data);
        } else {
          context.addIssue({ code: 'custom', message: `${JSON.stringify(id)} is not a source id` });
        }
      }
      return [...sources];
    }),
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
