import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';

import { API_BASE_PATH } from '@yajob/shared';
import { afterEach, describe, expect, it } from 'vitest';

import { API_ROOT } from '../src/config/paths.js';
import { createTestDatabase, type TestDatabase } from './database.js';

const MAIN_ENTRY = join(API_ROOT, 'dist', 'main.js');
const CLI_ENTRY = join(API_ROOT, 'dist', 'cli.js');
const WARNING_SNIPPET = 'YaJob API is exposed without authentication';

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '0.0.0.0', () => {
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

async function waitForHealth(
  port: number,
  child: ChildProcess,
  getOutput: () => { stdout: string; stderr: string },
  timeoutMs = 15_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      const { stdout, stderr } = getOutput();
      throw new Error(
        `API exited early (code=${String(child.exitCode)}, signal=${String(child.signalCode)})\nstdout:\n${stdout}\nstderr:\n${stderr}`,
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
  const { stdout, stderr } = getOutput();
  throw new Error(
    `Timed out waiting for API health on port ${String(port)}\nstdout:\n${stdout}\nstderr:\n${stderr}`,
  );
}

async function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve) => {
    const onClose = () => {
      clearTimeout(killTimer);
      resolve();
    };
    const killTimer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL');
      }
    }, 3000);
    killTimer.unref();
    child.once('close', onClose);
    child.kill('SIGTERM');
  });
}

describe('unauthenticated exposure startup warning (built processes)', () => {
  const children: ChildProcess[] = [];
  let db: TestDatabase | undefined;

  afterEach(async () => {
    while (children.length > 0) {
      const child = children.pop();
      if (child) await stopChild(child);
    }
    if (db) {
      const current = db;
      db = undefined;
      await current.cleanup();
    }
  });

  function spawnBuiltApi(extraEnv: Record<string, string | undefined>) {
    expect(
      existsSync(MAIN_ENTRY),
      `Expected ${MAIN_ENTRY} to exist (run \`pnpm typecheck\` or \`pnpm build\` first)`,
    ).toBe(true);
    const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: 'test', ...extraEnv };
    for (const [key, value] of Object.entries(extraEnv)) {
      if (value === undefined) {
        // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- unsetting child env var.
        delete env[key];
      }
    }
    const child = spawn(process.execPath, [MAIN_ENTRY], {
      cwd: API_ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    children.push(child);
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
    return { child, getOutput: () => ({ stdout, stderr }) };
  }

  it.each(['silent', 'error', 'fatal'] as const)(
    'prints the exposure warning once on stderr when exposed without credentials and LOG_LEVEL=%s',
    async (logLevel) => {
      db = await createTestDatabase();
      const port = await getFreePort();
      const { child, getOutput } = spawnBuiltApi({
        DATABASE_URL: db.url,
        HOST: '0.0.0.0',
        PORT: String(port),
        LOG_LEVEL: logLevel,
        AUTH_USERNAME: undefined,
        AUTH_PASSWORD: undefined,
        PUBLISH_ADDRESS: undefined,
      });

      await waitForHealth(port, child, getOutput);
      await stopChild(child);

      const { stdout, stderr } = getOutput();
      expect(countOccurrences(stderr, WARNING_SNIPPET)).toBe(1);
      expect(stdout).not.toContain(WARNING_SNIPPET);
    },
    20_000,
  );

  it('prints the exposure warning once via the logger (not twice) when LOG_LEVEL=warn', async () => {
    db = await createTestDatabase();
    const port = await getFreePort();
    const { child, getOutput } = spawnBuiltApi({
      DATABASE_URL: db.url,
      HOST: '0.0.0.0',
      PORT: String(port),
      LOG_LEVEL: 'warn',
      AUTH_USERNAME: undefined,
      AUTH_PASSWORD: undefined,
      PUBLISH_ADDRESS: undefined,
    });

    await waitForHealth(port, child, getOutput);
    await stopChild(child);

    const { stdout, stderr } = getOutput();
    expect(countOccurrences(stdout, WARNING_SNIPPET)).toBe(1);
    expect(stderr).not.toContain(WARNING_SNIPPET);
  }, 20_000);

  it('does not print the exposure warning when credentials are configured', async () => {
    db = await createTestDatabase();
    const port = await getFreePort();
    const { child, getOutput } = spawnBuiltApi({
      DATABASE_URL: db.url,
      HOST: '0.0.0.0',
      PORT: String(port),
      LOG_LEVEL: 'silent',
      AUTH_USERNAME: 'alice',
      AUTH_PASSWORD: 'secret-password',
      PUBLISH_ADDRESS: undefined,
    });

    await waitForHealth(port, child, getOutput);
    await stopChild(child);

    const { stdout, stderr } = getOutput();
    expect(stdout).not.toContain(WARNING_SNIPPET);
    expect(stderr).not.toContain(WARNING_SNIPPET);
  }, 20_000);

  it('never prints the exposure warning when running the built CLI with the same exposed env', async () => {
    expect(
      existsSync(CLI_ENTRY),
      `Expected ${CLI_ENTRY} to exist (run \`pnpm typecheck\` or \`pnpm build\` first)`,
    ).toBe(true);
    db = await createTestDatabase();

    for (const logLevel of ['silent', 'info'] as const) {
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        NODE_ENV: 'test',
        DATABASE_URL: db.url,
        HOST: '0.0.0.0',
        LOG_LEVEL: logLevel,
      };
      delete env.AUTH_USERNAME;
      delete env.AUTH_PASSWORD;
      delete env.PUBLISH_ADDRESS;

      const child = spawn(process.execPath, [CLI_ENTRY, 'profile', 'list'], {
        cwd: API_ROOT,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      children.push(child);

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

      const exitCode = await new Promise<number | null>((resolve, reject) => {
        child.once('error', reject);
        child.once('close', (code) => {
          resolve(code);
        });
      });

      expect(exitCode, `CLI exit code for LOG_LEVEL=${logLevel}\nstderr:\n${stderr}`).toBe(0);
      expect(stdout).toContain('No search profiles');
      expect(stdout).not.toContain(WARNING_SNIPPET);
      expect(stderr).not.toContain(WARNING_SNIPPET);
    }
  }, 20_000);
});
