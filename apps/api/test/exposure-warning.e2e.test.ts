import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';

import { API_BASE_PATH } from '@yajob/shared';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { API_ROOT } from '../src/config/paths.js';
import { createTestDatabase, type TestDatabase } from './database.js';

const SHARED_ROOT = join(API_ROOT, '..', '..', 'packages', 'shared');
const GENERATED_SRC_DIR = join(API_ROOT, 'src', 'generated');
const MAIN_ENTRY = join(API_ROOT, 'dist', 'main.js');
const CLI_ENTRY = join(API_ROOT, 'dist', 'cli.js');
const API_BUILD_INFO = join(API_ROOT, 'dist', 'tsconfig.tsbuildinfo');
const SHARED_ENTRY = join(SHARED_ROOT, 'dist', 'index.js');
const SHARED_BUILD_INFO = join(SHARED_ROOT, 'dist', 'tsconfig.tsbuildinfo');

const STALE_DIST_MESSAGE =
  'apps/api/dist is missing or older than src; run pnpm typecheck or pnpm build first';
const WARNING_SNIPPET = 'YaJob API is exposed without authentication';
const HEALTH_TIMEOUT_MS = 10_000;
const STOP_KILL_TIMEOUT_MS = 3000;
const MAX_EADDRINUSE_RETRIES = 3;
const TEST_TIMEOUT_MS =
  (MAX_EADDRINUSE_RETRIES + 1) * (HEALTH_TIMEOUT_MS + STOP_KILL_TIMEOUT_MS) + 5000;

function newestSourceMtimeMs(dir: string): number {
  let newest = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (fullPath === GENERATED_SRC_DIR) continue;
      newest = Math.max(newest, newestSourceMtimeMs(fullPath));
    } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) {
      newest = Math.max(newest, statSync(fullPath).mtimeMs);
    }
  }
  return newest;
}

function newestDistMtimeMs(entryPath: string, buildInfoPath: string): number {
  const entryMtime = statSync(entryPath).mtimeMs;
  if (!existsSync(buildInfoPath)) return entryMtime;
  return Math.max(entryMtime, statSync(buildInfoPath).mtimeMs);
}

function isDistFresh(): boolean {
  if (!existsSync(MAIN_ENTRY) || !existsSync(CLI_ENTRY) || !existsSync(SHARED_ENTRY)) {
    return false;
  }
  const apiNewestSrc = newestSourceMtimeMs(join(API_ROOT, 'src'));
  const sharedNewestSrc = newestSourceMtimeMs(join(SHARED_ROOT, 'src'));
  const apiDistMtime = Math.min(
    newestDistMtimeMs(MAIN_ENTRY, API_BUILD_INFO),
    newestDistMtimeMs(CLI_ENTRY, API_BUILD_INFO),
  );
  const sharedDistMtime = newestDistMtimeMs(SHARED_ENTRY, SHARED_BUILD_INFO);
  const mainSrcMtime = statSync(join(API_ROOT, 'src', 'main.ts')).mtimeMs;
  const cliSrcMtime = statSync(join(API_ROOT, 'src', 'cli.ts')).mtimeMs;

  return !(
    statSync(MAIN_ENTRY).mtimeMs < mainSrcMtime ||
    statSync(CLI_ENTRY).mtimeMs < cliSrcMtime ||
    apiDistMtime < apiNewestSrc ||
    sharedDistMtime < sharedNewestSrc
  );
}

function assertFreshDist(): void {
  if (!isDistFresh()) {
    throw new Error(STALE_DIST_MESSAGE);
  }
}

const skipForStaleDist = !isDistFresh() && !process.env.CI;
if (skipForStaleDist) {
  console.warn(
    'Skipping exposure-warning e2e tests because apps/api/dist is missing or older than src; run `pnpm typecheck` first.',
  );
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close(() => {
          reject(new Error('Failed to obtain ephemeral TCP port'));
        });
        return;
      }
      const { port } = address;
      server.close((error) => {
        if (error) reject(error);
        else resolve(port);
      });
    });
  });
}

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  return haystack.split(needle).length - 1;
}

interface ManagedChild {
  readonly child: ChildProcess;
  readonly closed: Promise<number | null>;
  getOutput(): { stdout: string; stderr: string };
}

async function waitForHealth(
  port: number,
  managed: ManagedChild,
  timeoutMs = HEALTH_TIMEOUT_MS,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (managed.child.exitCode !== null || managed.child.signalCode !== null) {
      await managed.closed;
      const { stdout, stderr } = managed.getOutput();
      throw new Error(
        `API exited early (code=${String(managed.child.exitCode)}, signal=${String(managed.child.signalCode)})\nstdout:\n${stdout}\nstderr:\n${stderr}`,
      );
    }
    try {
      const response = await fetch(`http://127.0.0.1:${String(port)}${API_BASE_PATH}/health`, {
        signal: AbortSignal.timeout(1000),
      });
      if (response.status === 200) return;
    } catch {
      // Server is still starting up.
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const { stdout, stderr } = managed.getOutput();
  throw new Error(
    `Timed out waiting for API health on port ${String(port)}\nstdout:\n${stdout}\nstderr:\n${stderr}`,
  );
}

async function stopChild(managed: ManagedChild): Promise<void> {
  if (managed.child.exitCode !== null || managed.child.signalCode !== null) {
    await managed.closed;
    return;
  }
  const killTimer = setTimeout(() => {
    if (managed.child.exitCode === null && managed.child.signalCode === null) {
      managed.child.kill('SIGKILL');
    }
  }, STOP_KILL_TIMEOUT_MS);
  killTimer.unref();
  try {
    managed.child.kill('SIGTERM');
    await managed.closed;
  } finally {
    clearTimeout(killTimer);
  }
}

describe.skipIf(skipForStaleDist)(
  'unauthenticated exposure startup warning (built processes)',
  () => {
    const children: ManagedChild[] = [];
    let db: TestDatabase | undefined;

    beforeAll(() => {
      assertFreshDist();
    });

    afterEach(async () => {
      while (children.length > 0) {
        const managed = children.pop();
        if (managed) await stopChild(managed);
      }
      if (db) {
        const current = db;
        db = undefined;
        await current.cleanup();
      }
    });

    function spawnBuiltProcess(
      entry: string,
      args: readonly string[],
      extraEnv: Record<string, string | undefined>,
    ): ManagedChild {
      const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: 'test', ...extraEnv };
      for (const [key, value] of Object.entries(extraEnv)) {
        if (value === undefined) {
          // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- unsetting child env var.
          delete env[key];
        }
      }
      const child = spawn(process.execPath, [entry, ...args], {
        cwd: API_ROOT,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        stdout += chunk;
      });
      child.stderr.on('data', (chunk: string) => {
        stderr += chunk;
      });
      const closed = new Promise<number | null>((resolve, reject) => {
        child.once('error', reject);
        child.once('close', (code) => {
          resolve(code);
        });
      });
      const managed: ManagedChild = { child, closed, getOutput: () => ({ stdout, stderr }) };
      children.push(managed);
      return managed;
    }

    async function startBuiltApi(
      extraEnv: Record<string, string | undefined>,
    ): Promise<ManagedChild> {
      assertFreshDist();
      for (let attempt = 0; attempt <= MAX_EADDRINUSE_RETRIES; attempt += 1) {
        const port = await getFreePort();
        const managed = spawnBuiltProcess(MAIN_ENTRY, [], {
          ...extraEnv,
          HOST: '127.0.0.1',
          PORT: String(port),
        });
        try {
          await waitForHealth(port, managed, HEALTH_TIMEOUT_MS);
          return managed;
        } catch (error) {
          await stopChild(managed);
          const { stdout, stderr } = managed.getOutput();
          if (`${stdout}\n${stderr}`.includes('EADDRINUSE') && attempt < MAX_EADDRINUSE_RETRIES) {
            continue;
          }
          throw error;
        }
      }
      throw new Error('Failed to start built API after retrying port allocation');
    }

    it.each(['silent', 'error', 'fatal'] as const)(
      'prints the exposure warning once on stderr when exposed without credentials and LOG_LEVEL=%s',
      async (logLevel) => {
        db = await createTestDatabase();
        const managed = await startBuiltApi({
          DATABASE_URL: db.url,
          PUBLISH_ADDRESS: '0.0.0.0',
          LOG_LEVEL: logLevel,
          AUTH_USERNAME: undefined,
          AUTH_PASSWORD: undefined,
        });

        await stopChild(managed);

        const { stdout, stderr } = managed.getOutput();
        expect(countOccurrences(stderr, WARNING_SNIPPET)).toBe(1);
        expect(stdout).not.toContain(WARNING_SNIPPET);
      },
      TEST_TIMEOUT_MS,
    );

    it(
      'prints the exposure warning once via the logger (not twice) when LOG_LEVEL=warn',
      async () => {
        db = await createTestDatabase();
        const managed = await startBuiltApi({
          DATABASE_URL: db.url,
          PUBLISH_ADDRESS: '0.0.0.0',
          LOG_LEVEL: 'warn',
          AUTH_USERNAME: undefined,
          AUTH_PASSWORD: undefined,
        });

        await stopChild(managed);

        const { stdout, stderr } = managed.getOutput();
        expect(countOccurrences(stdout, WARNING_SNIPPET)).toBe(1);
        expect(stderr).not.toContain(WARNING_SNIPPET);
      },
      TEST_TIMEOUT_MS,
    );

    it(
      'does not print the exposure warning when credentials are configured',
      async () => {
        db = await createTestDatabase();
        const managed = await startBuiltApi({
          DATABASE_URL: db.url,
          PUBLISH_ADDRESS: '0.0.0.0',
          LOG_LEVEL: 'silent',
          AUTH_USERNAME: 'alice',
          AUTH_PASSWORD: 'secret-password',
        });

        await stopChild(managed);

        const { stdout, stderr } = managed.getOutput();
        expect(stdout).not.toContain(WARNING_SNIPPET);
        expect(stderr).not.toContain(WARNING_SNIPPET);
      },
      TEST_TIMEOUT_MS,
    );

    it(
      'never prints the exposure warning when running the built CLI with the same exposed env',
      async () => {
        assertFreshDist();
        db = await createTestDatabase();

        for (const logLevel of ['silent', 'info'] as const) {
          const managed = spawnBuiltProcess(CLI_ENTRY, ['profile', 'list'], {
            DATABASE_URL: db.url,
            HOST: '127.0.0.1',
            PUBLISH_ADDRESS: '0.0.0.0',
            LOG_LEVEL: logLevel,
            AUTH_USERNAME: undefined,
            AUTH_PASSWORD: undefined,
          });

          const exitCode = await managed.closed;
          const { stdout, stderr } = managed.getOutput();

          expect(exitCode, `CLI exit code for LOG_LEVEL=${logLevel}\nstderr:\n${stderr}`).toBe(0);
          expect(stdout).toContain('No search profiles');
          expect(stdout).not.toContain(WARNING_SNIPPET);
          expect(stderr).not.toContain(WARNING_SNIPPET);
        }
      },
      TEST_TIMEOUT_MS,
    );
  },
);
