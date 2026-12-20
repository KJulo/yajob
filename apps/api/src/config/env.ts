import { type JobSource, JobSourceSchema } from '@yajob/shared';
import { z } from 'zod';

import { hasControlChars } from '../text/unsafe-chars.js';
import { configuredHostname, isWildcardHost, parseOrigin } from './host.js';
import { DEFAULT_DATABASE_URL, sqliteUrlProblem } from './database-url.js';
import {
  HONEST_USER_AGENT,
  MAX_HTTP_DELAY_MS,
  SOURCE_KEY,
  sourcePolicyPresetSchema,
} from './http-schemas.js';

/**
 * Parses a non-empty numeric string so blank or whitespace-only env vars (such as
 * `HTTP_MIN_INTERVAL_MS=""`) are rejected instead of coercing to `0` via `Number("")`.
 */
function parseEnvNumber(value: unknown): unknown {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '') return Number.NaN;
    return Number(trimmed);
  }
  return value;
}

/** A whole number of milliseconds, read from a non-empty string. */
function milliseconds(defaultValue: number) {
  return z
    .preprocess(
      parseEnvNumber,
      z
        .number({ error: 'Must be a whole number of milliseconds' })
        .int()
        .min(0)
        .max(MAX_HTTP_DELAY_MS),
    )
    .default(defaultValue);
}

/** A whole number within `[min, max]`, read from a non-empty string. */
function wholeNumber(defaultValue: number, min: number, max: number) {
  return z
    .preprocess(
      parseEnvNumber,
      z.number({ error: 'Must be a whole number' }).int().min(min).max(max),
    )
    .default(defaultValue);
}

/** A boolean flag, read from `"true"` or `"false"`. */
function booleanFlag(defaultValue: boolean) {
  return z
    .enum(['true', 'false'], { error: 'Must be "true" or "false"' })
    .transform((value) => value === 'true')
    .default(defaultValue);
}

/** HTTP statuses the client may retry: `429` and `5xx`. Other `4xx` are never retried. */
const retryStatuses = z
  .string()
  .transform((value, context) => {
    const statuses = value
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part !== '')
      .map(Number);
    const invalid = statuses.filter(
      (status) => !Number.isInteger(status) || (status !== 429 && (status < 500 || status > 599)),
    );
    if (invalid.length > 0) {
      context.addIssue({
        code: 'custom',
        message: 'Must be a comma-separated list of 429 and 5xx statuses',
      });
      return z.NEVER;
    }
    return statuses;
  })
  .default([429, 500, 502, 503, 504]);

/** `HTTP_SOURCE_OVERRIDES`: a JSON object of partial source policies, keyed by source. */
const sourceOverrides = z
  .string()
  .transform((value, context): unknown => {
    if (value.trim() === '') return {};
    let parsed: unknown;
    try {
      parsed = JSON.parse(value);
    } catch {
      context.addIssue({ code: 'custom', message: 'Must be a JSON object' });
      return z.NEVER;
    }
    if (typeof parsed === 'object' && parsed !== null && Object.hasOwn(parsed, '__proto__')) {
      context.addIssue({
        code: 'custom',
        message: 'Source keys are lowercase letters, digits and dashes',
      });
      return z.NEVER;
    }
    return parsed;
  })
  .pipe(
    z.record(
      z
        .string()
        .regex(SOURCE_KEY, { error: 'Source keys are lowercase letters, digits and dashes' }),
      sourcePolicyPresetSchema,
    ),
  )
  .default({});

const ipv4Schema = z.ipv4();
const ipv6Schema = z.ipv6();

function isValidPublishAddress(value: string): boolean {
  if (value.startsWith('[') && value.endsWith(']')) {
    return ipv6Schema.safeParse(value.slice(1, -1)).success;
  }
  return ipv4Schema.safeParse(value).success || ipv6Schema.safeParse(value).success;
}

/**
 * Environment variables the API reads. Every variable has a default, so the API runs with zero
 * configuration; `.env.example` documents them. Invalid values stop the API at startup.
 */
const baseEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  /**
   * Interface to listen on. `127.0.0.1` keeps the API reachable from this machine only; set
   * `0.0.0.0` (or a specific address) to opt in to your network.
   */
  HOST: z
    .union([z.ipv4(), z.ipv6(), z.hostname()], { error: 'Must be an IP address or a hostname' })
    .default('127.0.0.1'),
  /**
   * Host IP address Docker publishes the API port on (IPv4, or IPv6 with or without brackets).
   * Tells the API whether its published port is exposed beyond loopback.
   */
  PUBLISH_ADDRESS: z
    .string({ error: 'Must be an IPv4 or IPv6 address' })
    .refine(isValidPublishAddress, { error: 'Must be an IPv4 or IPv6 address' })
    .optional(),
  /**
   * Optional HTTP Basic authentication credentials. Both must be set together or both left unset.
   * Values are used verbatim (no trimming) and never included in error messages.
   */
  AUTH_USERNAME: z
    .string({ error: 'AUTH_USERNAME must be a string' })
    .superRefine((value, context) => {
      if (value.trim().length === 0) {
        context.addIssue({
          code: 'custom',
          message: 'AUTH_USERNAME must not be empty or whitespace-only',
        });
      }
      if (value.includes(':')) {
        context.addIssue({ code: 'custom', message: 'AUTH_USERNAME must not contain ":"' });
      }
      if (hasControlChars(value)) {
        context.addIssue({
          code: 'custom',
          message: 'AUTH_USERNAME must not contain control characters',
        });
      }
    })
    .optional(),
  AUTH_PASSWORD: z
    .string({ error: 'AUTH_PASSWORD must be a string' })
    .superRefine((value, context) => {
      if (value.trim().length === 0) {
        context.addIssue({
          code: 'custom',
          message: 'AUTH_PASSWORD must not be empty or whitespace-only',
        });
      }
      if (hasControlChars(value)) {
        context.addIssue({
          code: 'custom',
          message: 'AUTH_PASSWORD must not contain control characters',
        });
      }
    })
    .optional(),
  /** Internal to docker-compose.yml: non-empty when Compose saw AUTH_* credentials. */
  AUTH_EXPECTED: z.string().optional(),
  ALLOWED_HOSTS: z
    .string()
    .optional()
    .transform((value, context) => {
      const hosts = (value ?? '')
        .split(',')
        .map((host) => host.trim())
        .filter(Boolean);
      const hostname = z.union([z.ipv4(), z.ipv6(), z.hostname()]);
      for (const host of hosts) {
        const normalized = configuredHostname(host);
        if (!hostname.safeParse(host).success || !normalized || isWildcardHost(normalized))
          context.addIssue({
            code: 'custom',
            message: `Invalid allowed host: ${JSON.stringify(host)}`,
          });
      }
      return hosts.map((host) => configuredHostname(host) ?? host);
    }),
  ALLOWED_ORIGINS: z
    .string()
    .optional()
    .transform((value, context) => {
      const origins: string[] = [];
      for (const item of (value ?? '')
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean)) {
        const origin = parseOrigin(item);
        if (!origin)
          context.addIssue({
            code: 'custom',
            message: `Invalid allowed origin: ${JSON.stringify(item)}`,
          });
        else origins.push(origin.origin);
      }
      return origins;
    }),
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

  /** Days after application activity before a follow-up is due. */
  FOLLOW_UP_DAYS: wholeNumber(7, 1, 365),

  // Outbound HTTP client used by the job source providers (`src/http`, see apps/api/README.md).
  /**
   * `User-Agent` sent with every outbound request. Defaults to
   * `YaJob/<version> (+https://github.com/KJulo/yajob)`. It must identify YaJob honestly (see the
   * provider rules in CONTRIBUTING.md): the `YaJob/<version>` token and the repository URL, plus
   * an optional contact, e.g. `YaJob/0.1.0 (+https://github.com/KJulo/yajob; ops@example.org)`.
   */
  HTTP_USER_AGENT: z
    .string()
    .trim()
    .regex(HONEST_USER_AGENT, {
      error:
        'Must be "YaJob/<version> (+https://github.com/KJulo/yajob)", optionally with an ASCII "; <contact>" before the closing parenthesis',
    })
    .optional(),
  HTTP_RETRY_STATUSES: retryStatuses,
  // Policy of every source, unless a provider registers its own preset or HTTP_SOURCE_OVERRIDES
  // overrides it (see `SourcePolicy` in `http-schemas.ts` for each field).
  HTTP_TIMEOUT_MS: wholeNumber(30_000, 1, 600_000),
  HTTP_MAX_ATTEMPTS: wholeNumber(3, 1, 10),
  HTTP_RETRY_BASE_DELAY_MS: milliseconds(1000),
  HTTP_RETRY_MAX_DELAY_MS: milliseconds(60_000),
  HTTP_MAX_RATE_LIMIT_RETRIES: wholeNumber(1, 0, 10),
  HTTP_MIN_INTERVAL_MS: milliseconds(1000),
  HTTP_JITTER_MS: milliseconds(0),
  HTTP_MAX_CONCURRENCY: wholeNumber(1, 1, 100),
  HTTP_RATE_LIMIT_COOLDOWN_MS: milliseconds(30_000),
  /**
   * Per-source overrides, as a JSON object keyed by source, e.g.
   * `{"linkedin":{"minIntervalMs":60000},"getonbrd":{"maxConcurrency":2}}`. They win over the
   * defaults above and over the presets that provider modules register.
   */
  HTTP_SOURCE_OVERRIDES: sourceOverrides,

  // LinkedIn provider (opt-in restricted source, see docs/sources/linkedin.md).
  /** Maximum listing pages (10 cards each) fetched per search run before stopping as partial. */
  LINKEDIN_MAX_PAGES: wholeNumber(10, 1, 100),
  /**
   * Enable LinkedIn detail fetches (`fetchDetail()`). Off by default because each detail page is
   * an extra request paced at ≥ 30 s.
   */
  LINKEDIN_FETCH_DETAIL: booleanFlag(false),
});

function checkAuthConsistency(
  env: {
    readonly AUTH_USERNAME?: unknown;
    readonly AUTH_PASSWORD?: unknown;
    readonly AUTH_EXPECTED?: unknown;
  },
  context: z.RefinementCtx,
): void {
  if (env.AUTH_USERNAME !== undefined && env.AUTH_PASSWORD === undefined) {
    context.addIssue({
      code: 'custom',
      path: ['AUTH_PASSWORD'],
      message: 'AUTH_PASSWORD must be set when AUTH_USERNAME is set',
    });
  }
  if (env.AUTH_PASSWORD !== undefined && env.AUTH_USERNAME === undefined) {
    context.addIssue({
      code: 'custom',
      path: ['AUTH_USERNAME'],
      message: 'AUTH_USERNAME must be set when AUTH_PASSWORD is set',
    });
  }
  if (
    typeof env.AUTH_EXPECTED === 'string' &&
    env.AUTH_EXPECTED !== '' &&
    env.AUTH_USERNAME === undefined &&
    env.AUTH_PASSWORD === undefined
  ) {
    context.addIssue({
      code: 'custom',
      path: ['AUTH_EXPECTED'],
      message:
        'Docker Compose saw credentials that did not reach the container; put AUTH_USERNAME and AUTH_PASSWORD in the .env file next to docker-compose.yml',
    });
  }
}

const authConsistencySchema = z
  .object({
    AUTH_USERNAME: z.unknown().optional(),
    AUTH_PASSWORD: z.unknown().optional(),
    AUTH_EXPECTED: z.unknown().optional(),
  })
  .superRefine(checkAuthConsistency);

export const envSchema = baseEnvSchema.superRefine(checkAuthConsistency);

export type Env = z.infer<typeof envSchema>;

/**
 * `validate` function for `ConfigModule.forRoot`. Throwing here aborts the bootstrap, so a
 * missing or invalid variable fails fast with a readable list of problems.
 */
export function validateEnv(config: Record<string, unknown>): Env {
  const result = baseEnvSchema.safeParse(config);
  const authResult = authConsistencySchema.safeParse(config);
  if (!result.success || !authResult.success) {
    const issues = [
      ...(result.success ? [] : result.error.issues),
      ...(authResult.success ? [] : authResult.error.issues),
    ];
    throw new Error(
      `Invalid environment configuration:\n${z.prettifyError(new z.ZodError(issues))}`,
    );
  }
  return result.data;
}
