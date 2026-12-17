import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ORPCModule } from '@orpc/nest';
import { API_BASE_PATH } from '@yajob/shared';
import { Logger } from 'nestjs-pino';
import { expect, vi } from 'vitest';

import { CoreModule } from '../src/core.module.js';
import { ApplicationsModule } from '../src/modules/applications/index.js';
import { DiscoveryModule, JobOfferQueryService } from '../src/modules/discovery/index.js';
import { HealthModule } from '../src/modules/health/index.js';
import { RestModule } from '../src/rest/rest.module.js';
import { createTestDatabase } from './database.js';

function basicHeader(username: string, password: string): string {
  return `Basic ${Buffer.from(`${username}:${password}`, 'utf8').toString('base64')}`;
}

async function waitForLogContents(
  filePath: string,
  predicate: (contents: string) => boolean,
  timeoutMs = 5000,
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  let last = '';
  while (Date.now() < deadline) {
    try {
      last = await readFile(filePath, 'utf8');
      if (predicate(last)) return last;
    } catch {
      // File may not exist yet while the worker transport initializes.
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return last;
}

/**
 * Boots a real Nest HTTP app with the requested `NODE_ENV` (`production` for JSON logs,
 * `development` for pretty logs), sends a 200, a 401 and a 500 request with `Authorization` and
 * `Proxy-Authorization` headers, and asserts the captured log file never contains any credentials.
 *
 * Run each mode in its own test file so `nestjs-pino`'s module-level root logger starts fresh.
 */
export async function verifyCredentialLogRedaction(
  nodeEnv: 'production' | 'development',
): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'yajob-log-redact-'));
  const logFile = join(dir, `${nodeEnv}.log`);
  const db = await createTestDatabase();
  const previous = {
    DATABASE_URL: process.env.DATABASE_URL,
    NODE_ENV: process.env.NODE_ENV,
    LOG_LEVEL: process.env.LOG_LEVEL,
    AUTH_USERNAME: process.env.AUTH_USERNAME,
    AUTH_PASSWORD: process.env.AUTH_PASSWORD,
  };
  const user = 'loguser-sentinel';
  const pass = 'logpass-sentinel-200-500';
  const wrongPass = 'wrongpass-sentinel-401';
  const proxyPass = 'proxypass-sentinel-header';
  const validAuth = basicHeader(user, pass);
  const wrongAuth = basicHeader(user, wrongPass);
  const proxyAuth = basicHeader('proxyuser-sentinel', proxyPass);
  const validToken = validAuth.split(' ')[1] ?? '';
  const wrongToken = wrongAuth.split(' ')[1] ?? '';
  const proxyToken = proxyAuth.split(' ')[1] ?? '';

  let app: INestApplication | undefined;
  try {
    process.env.DATABASE_URL = db.url;
    process.env.NODE_ENV = nodeEnv;
    process.env.LOG_LEVEL = 'info';
    process.env.AUTH_USERNAME = user;
    process.env.AUTH_PASSWORD = pass;

    const mod = await Test.createTestingModule({
      imports: [
        CoreModule.forRoot({
          logDestination: 'stdout',
          logFile,
          ignoreEnvFile: true,
        }),
        ORPCModule.forRoot({}),
        DiscoveryModule,
        ApplicationsModule,
        HealthModule,
        RestModule,
      ],
    }).compile();
    app = mod.createNestApplication({ bufferLogs: true });
    app.useLogger(app.get(Logger));
    app.setGlobalPrefix(API_BASE_PATH);
    await app.listen(0, '127.0.0.1');
    const baseUrl = await app.getUrl();

    // 200 OK with Authorization and Proxy-Authorization.
    const ok = await fetch(`${baseUrl}${API_BASE_PATH}/jobs?case=200`, {
      headers: { authorization: validAuth, 'proxy-authorization': proxyAuth },
    });
    expect(ok.status).toBe(200);

    // 401 Unauthorized with wrong Authorization and Proxy-Authorization.
    const unauth = await fetch(`${baseUrl}${API_BASE_PATH}/jobs?case=401`, {
      headers: { authorization: wrongAuth, 'proxy-authorization': proxyAuth },
    });
    expect(unauth.status).toBe(401);

    // 500 Internal Server Error with valid Authorization and Proxy-Authorization.
    const spy = vi
      .spyOn(app.get(JobOfferQueryService), 'query')
      .mockRejectedValueOnce(new Error('forced-500-failure'));
    try {
      const fail = await fetch(`${baseUrl}${API_BASE_PATH}/jobs?case=500`, {
        headers: { authorization: validAuth, 'proxy-authorization': proxyAuth },
      });
      expect(fail.status).toBe(500);
    } finally {
      spy.mockRestore();
    }

    const logs = await waitForLogContents(
      logFile,
      (text) => text.includes('case=200') && text.includes('case=401') && text.includes('case=500'),
    );

    expect(logs).toContain('case=200');
    expect(logs).toContain('case=401');
    expect(logs).toContain('case=500');
    expect(logs).toContain('[Redacted]');

    for (const secret of [user, pass, wrongPass, proxyPass, validToken, wrongToken, proxyToken]) {
      expect(logs).not.toContain(secret);
    }

    if (nodeEnv === 'production') {
      const lines = logs
        .trim()
        .split('\n')
        .map(
          (line) =>
            JSON.parse(line) as {
              req?: { url?: string; headers?: Record<string, unknown> };
              res?: { statusCode?: number };
            },
        );
      for (const [marker, expectedStatus] of [
        ['case=200', 200],
        ['case=401', 401],
        ['case=500', 500],
      ] as const) {
        const entry = lines.find((line) => line.req?.url?.includes(marker));
        expect(entry, marker).toBeDefined();
        expect(entry?.res?.statusCode, marker).toBe(expectedStatus);
        expect(entry?.req?.headers?.authorization, marker).toBe('[Redacted]');
        expect(entry?.req?.headers?.['proxy-authorization'], marker).toBe('[Redacted]');
      }
    } else {
      // Development format is pretty-printed, not raw JSON lines.
      expect(() => JSON.parse(logs.trim().split('\n')[0] ?? '') as unknown).toThrow();
    }
  } finally {
    await app?.close();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) {
        // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- restoring test env.
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
    await db.cleanup();
    await rm(dir, { recursive: true, force: true });
  }
}
