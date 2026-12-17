import { request as httpRequest } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ORPCModule } from '@orpc/nest';
import { API_BASE_PATH } from '@yajob/shared';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { runCli } from '../src/cli/run-cli.js';
import { CoreModule, type CoreModuleOptions } from '../src/core.module.js';
import { ApplicationsModule } from '../src/modules/applications/index.js';
import { DiscoveryModule } from '../src/modules/discovery/index.js';
import { HealthModule } from '../src/modules/health/index.js';
import { RestModule } from '../src/rest/rest.module.js';
import { createTestDatabase, type TestDatabase } from './database.js';

interface OpenApiDocument {
  components?: {
    securitySchemes?: Record<string, unknown>;
  };
  security?: Record<string, string[]>[];
  paths: Record<
    string,
    Record<
      string,
      {
        security?: Record<string, string[]>[];
        responses?: Record<string, unknown>;
      }
    >
  >;
}

const HTTP_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'head', 'options']);
const EXPECTED_WWW_AUTHENTICATE = 'Basic realm="YaJob", charset="UTF-8"';
const EXPECTED_UNAUTHORIZED_BODY = {
  defined: true,
  code: 'UNAUTHORIZED',
  status: 401,
  message: 'Unauthorized',
};

function basicHeader(username: string, password: string, scheme = 'Basic'): string {
  return `${scheme} ${Buffer.from(`${username}:${password}`, 'utf8').toString('base64')}`;
}

function rawHttpRequest(
  baseUrl: string,
  path: string,
  options: {
    method?: string;
    host?: string;
    headers?: Record<string, string>;
    body?: string;
  } = {},
): Promise<{
  status: number | undefined;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}> {
  return new Promise((resolve, reject) => {
    const address = new URL(baseUrl);
    const req = httpRequest(
      {
        hostname: '127.0.0.1',
        port: address.port,
        path,
        method: options.method ?? 'GET',
        agent: false,
        ...(options.host !== undefined && { setHost: false }),
        headers: {
          ...(options.host !== undefined && { host: options.host }),
          ...options.headers,
        },
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          body += chunk;
        });
        res.on('end', () => {
          resolve({ status: res.statusCode, headers: res.headers, body });
        });
      },
    );
    req.on('error', reject);
    req.end(options.body);
  });
}

async function createTestApp(
  coreOptions: CoreModuleOptions,
): Promise<{ app: INestApplication; baseUrl: string }> {
  const mod = await Test.createTestingModule({
    imports: [
      CoreModule.forRoot(coreOptions),
      ORPCModule.forRoot({}),
      DiscoveryModule,
      ApplicationsModule,
      HealthModule,
      RestModule,
    ],
  }).compile();
  const app = mod.createNestApplication({ logger: false });
  app.setGlobalPrefix(API_BASE_PATH);
  await app.listen(0, '127.0.0.1');
  return { app, baseUrl: await app.getUrl() };
}

describe('HTTP Basic auth disabled (default)', () => {
  let app: INestApplication;
  let db: TestDatabase;
  let baseUrl: string;
  let previousDbUrl: string | undefined;

  beforeAll(async () => {
    db = await createTestDatabase();
    previousDbUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL = db.url;
    ({ app, baseUrl } = await createTestApp({ logDestination: 'stdout' }));
  });

  afterAll(async () => {
    await app.close();
    if (previousDbUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousDbUrl;
    await db.cleanup();
  });

  it('allows requests without credentials and advertises optional basicAuth in OpenAPI', async () => {
    expect((await fetch(`${baseUrl}${API_BASE_PATH}/health`)).status).toBe(200);
    expect((await fetch(`${baseUrl}${API_BASE_PATH}/jobs`)).status).toBe(200);
    expect((await fetch(`${baseUrl}${API_BASE_PATH}/applications`)).status).toBe(200);
    expect((await fetch(`${baseUrl}${API_BASE_PATH}/does-not-exist`)).status).toBe(404);

    const specResponse = await fetch(`${baseUrl}${API_BASE_PATH}/openapi.json`);
    expect(specResponse.status).toBe(200);
    const spec = (await specResponse.json()) as OpenApiDocument;
    expect(spec.components?.securitySchemes?.basicAuth).toEqual({
      type: 'http',
      scheme: 'basic',
    });
    expect(spec.security).toEqual([{}, { basicAuth: [] }]);
    expect(spec.paths['/health']?.get?.security).toEqual([]);
  });
});

describe('HTTP Basic auth enabled', () => {
  const username = 'alíce';
  const password = 'p@ss:wörd:🔑';
  let app: INestApplication;
  let db: TestDatabase;
  let baseUrl: string;
  let previousDbUrl: string | undefined;
  let previousAuthUser: string | undefined;
  let previousAuthPass: string | undefined;

  beforeAll(async () => {
    db = await createTestDatabase();
    previousDbUrl = process.env.DATABASE_URL;
    previousAuthUser = process.env.AUTH_USERNAME;
    previousAuthPass = process.env.AUTH_PASSWORD;
    process.env.DATABASE_URL = db.url;
    ({ app, baseUrl } = await createTestApp({
      logDestination: 'stdout',
      envDefaults: {
        AUTH_USERNAME: username,
        AUTH_PASSWORD: password,
      },
    }));
  });

  afterAll(async () => {
    await app.close();
    if (previousDbUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousDbUrl;
    if (previousAuthUser === undefined) delete process.env.AUTH_USERNAME;
    else process.env.AUTH_USERNAME = previousAuthUser;
    if (previousAuthPass === undefined) delete process.env.AUTH_PASSWORD;
    else process.env.AUTH_PASSWORD = previousAuthPass;
    await db.cleanup();
  });

  it('accepts valid credentials including colons, non-ASCII, and case-insensitive scheme', async () => {
    for (const scheme of ['Basic', 'basic', 'BASIC', 'bAsIc']) {
      const response = await fetch(`${baseUrl}${API_BASE_PATH}/jobs`, {
        headers: { authorization: basicHeader(username, password, scheme) },
      });
      expect(response.status, scheme).toBe(200);
    }

    const post = await fetch(`${baseUrl}${API_BASE_PATH}/applications`, {
      method: 'POST',
      headers: {
        authorization: basicHeader(username, password),
        'content-type': 'application/json',
      },
      body: JSON.stringify({ url: 'https://example.com/auth-test' }),
    });
    expect(post.status).toBe(201);
  });

  it('returns an identical 401 for missing, wrong, malformed, or wrong-scheme credentials', async () => {
    const cases: [string, string | undefined][] = [
      ['missing header', undefined],
      ['wrong username', basicHeader('bob', password)],
      ['wrong password', basicHeader(username, 'wrong-password')],
      ['empty credentials', basicHeader('', '')],
      ['malformed characters', 'Basic !!!not-base64!!!'],
      ['truncated base64', 'Basic YQ'],
      ['bad padding length', 'Basic YWJj='],
      [
        'trailing garbage',
        `Basic ${Buffer.from(`${username}:${password}`).toString('base64')} extra`,
      ],
      ['non-zero trailing bits', 'Basic YR=='],
      ['empty token', 'Basic '],
      ['bearer scheme', `Bearer ${Buffer.from(`${username}:${password}`).toString('base64')}`],
      ['digest scheme', 'Digest username="alice"'],
      ['adjacent scheme', `BasicAuth ${Buffer.from(`${username}:${password}`).toString('base64')}`],
    ];

    for (const [label, header] of cases) {
      const response = await fetch(`${baseUrl}${API_BASE_PATH}/jobs`, {
        ...(header !== undefined && { headers: { authorization: header } }),
      });
      expect(response.status, label).toBe(401);
      expect(response.headers.get('www-authenticate'), label).toBe(EXPECTED_WWW_AUTHENTICATE);
      expect(await response.json(), label).toEqual(EXPECTED_UNAUTHORIZED_BODY);
    }
  });

  it('runs RequestGuard before BasicAuthMiddleware (403 and 415 before 401)', async () => {
    const badHost = await rawHttpRequest(baseUrl, `${API_BASE_PATH}/jobs`, {
      host: 'evil.example',
    });
    expect(badHost.status).toBe(403);
    expect(JSON.parse(badHost.body) as unknown).toMatchObject({ code: 'FORBIDDEN' });

    const badOrigin = await rawHttpRequest(baseUrl, `${API_BASE_PATH}/jobs`, {
      host: 'localhost',
      headers: { origin: 'https://evil.example' },
    });
    expect(badOrigin.status).toBe(403);
    expect(JSON.parse(badOrigin.body) as unknown).toMatchObject({ code: 'FORBIDDEN' });

    const badContentType = await fetch(`${baseUrl}${API_BASE_PATH}/applications`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: 'not json',
    });
    expect(badContentType.status).toBe(415);
    expect(await badContentType.json()).toMatchObject({ code: 'UNSUPPORTED_MEDIA_TYPE' });
  });

  it('keeps only exact GET/HEAD health and openapi.json public and fails closed on other spellings, methods, and unknown paths', async () => {
    for (const [method, path] of [
      ['GET', `${API_BASE_PATH}/health`],
      ['HEAD', `${API_BASE_PATH}/health`],
      ['GET', `${API_BASE_PATH}/health?probe=1`],
      ['GET', `${API_BASE_PATH}/openapi.json`],
      ['HEAD', `${API_BASE_PATH}/openapi.json`],
      ['GET', `${API_BASE_PATH}/openapi.json?v=1`],
    ] as const) {
      const response = await rawHttpRequest(baseUrl, path, { method });
      expect(response.status, `${method} ${path}`).toBe(200);
    }

    for (const path of [
      `${API_BASE_PATH}/Health`,
      '/API/v1/health',
      `${API_BASE_PATH}/health/`,
      `${API_BASE_PATH}/%68ealth`,
      `${API_BASE_PATH}//health`,
      `${API_BASE_PATH}/OpenAPI.json`,
      `${API_BASE_PATH}/openapi.json/`,
      `${API_BASE_PATH}/openapi%2ejson`,
      `${API_BASE_PATH}/does-not-exist`,
    ]) {
      const response = await rawHttpRequest(baseUrl, path);
      expect(response.status, `GET ${path}`).toBe(401);
      expect(response.headers['www-authenticate'], `GET ${path}`).toBe(EXPECTED_WWW_AUTHENTICATE);
    }

    for (const path of [`${API_BASE_PATH}/health`, `${API_BASE_PATH}/openapi.json`]) {
      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
        const isWrite = method !== 'OPTIONS';
        const response = await rawHttpRequest(baseUrl, path, {
          method,
          ...(isWrite && { headers: { 'content-type': 'application/json' }, body: '{}' }),
        });
        expect(response.status, `${method} ${path}`).toBe(401);
      }
    }

    const notFoundWithAuth = await fetch(`${baseUrl}${API_BASE_PATH}/does-not-exist`, {
      headers: { authorization: basicHeader(username, password) },
    });
    expect(notFoundWithAuth.status).toBe(404);
  });

  it('requires credentials on every OpenAPI operation except health', async () => {
    const specResponse = await fetch(`${baseUrl}${API_BASE_PATH}/openapi.json`);
    expect(specResponse.status).toBe(200);
    const spec = (await specResponse.json()) as OpenApiDocument;

    expect(spec.components?.securitySchemes?.basicAuth).toEqual({
      type: 'http',
      scheme: 'basic',
    });
    expect(spec.security).toEqual([{ basicAuth: [] }]);
    expect(spec.paths['/health']?.get?.security).toEqual([]);

    let checkedProtected = 0;
    for (const [pathTemplate, pathItem] of Object.entries(spec.paths)) {
      for (const [method, operation] of Object.entries(pathItem)) {
        if (!HTTP_METHODS.has(method.toLowerCase())) continue;
        const resolvedPath = `${API_BASE_PATH}${pathTemplate.replace(/\{[^}]+\}/g, 'test-id')}`;
        const upper = method.toUpperCase();
        const isWrite = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(upper);
        const response = await fetch(`${baseUrl}${resolvedPath}`, {
          method: upper,
          ...(isWrite && { headers: { 'content-type': 'application/json' }, body: '{}' }),
        });
        if (pathTemplate === '/health' && upper === 'GET') {
          expect(response.status).toBe(200);
        } else {
          checkedProtected += 1;
          expect(response.status, `${upper} ${pathTemplate}`).toBe(401);
          expect(response.headers.get('www-authenticate'), `${upper} ${pathTemplate}`).toBe(
            EXPECTED_WWW_AUTHENTICATE,
          );
          const unauthorizedSpec = operation.responses?.['401'] as
            | {
                content?: {
                  'application/json'?: {
                    schema?: {
                      oneOf?: {
                        properties?: Record<string, unknown>;
                        required?: string[];
                      }[];
                    };
                  };
                };
              }
            | undefined;
          expect(unauthorizedSpec, `${upper} ${pathTemplate} 401 in OpenAPI`).toBeDefined();
          const definedBranch = unauthorizedSpec?.content?.['application/json']?.schema?.oneOf?.[0];
          expect(definedBranch?.required, `${upper} ${pathTemplate} 401 required`).toEqual([
            'defined',
            'code',
            'status',
            'message',
          ]);
          expect(
            definedBranch?.properties,
            `${upper} ${pathTemplate} 401 properties`,
          ).toMatchObject({
            defined: { const: EXPECTED_UNAUTHORIZED_BODY.defined },
            code: { const: EXPECTED_UNAUTHORIZED_BODY.code },
            status: { const: EXPECTED_UNAUTHORIZED_BODY.status },
            message: { type: 'string', default: EXPECTED_UNAUTHORIZED_BODY.message },
          });
          expect(await response.json(), `${upper} ${pathTemplate} 401 body`).toEqual(
            EXPECTED_UNAUTHORIZED_BODY,
          );
        }
      }
    }
    expect(checkedProtected).toBeGreaterThan(0);
  });

  it('validates new env vars in the CLI without requiring auth or logging exposure warnings', async () => {
    const previous = {
      AUTH_USERNAME: process.env.AUTH_USERNAME,
      AUTH_PASSWORD: process.env.AUTH_PASSWORD,
      PUBLISH_ADDRESS: process.env.PUBLISH_ADDRESS,
      HOST: process.env.HOST,
    };
    const restore = () => {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) {
          // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- restoring test env.
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      }
    };

    try {
      process.env.AUTH_USERNAME = username;
      process.env.AUTH_PASSWORD = password;
      process.env.HOST = '0.0.0.0';
      let out = '';
      let err = '';
      expect(
        await runCli(['sources'], {
          streams: {
            out: (s) => {
              out += s;
            },
            err: (s) => {
              err += s;
            },
          },
        }),
      ).toBe(0);
      expect(out).toContain('getonbrd');
      expect(err).not.toContain('exposed without authentication');

      // Invalid auth (only username set) fails the CLI without leaking the secret.
      delete process.env.AUTH_PASSWORD;
      const secretUser = 'cli-secret-user-sentinel';
      process.env.AUTH_USERNAME = secretUser;
      err = '';
      expect(
        await runCli(['sources'], {
          streams: {
            out: vi.fn(),
            err: (s) => {
              err += s;
            },
          },
        }),
      ).toBe(1);
      expect(err).toContain('AUTH_PASSWORD');
      expect(err).not.toContain(secretUser);

      // Invalid PUBLISH_ADDRESS fails the CLI.
      delete process.env.AUTH_USERNAME;
      process.env.PUBLISH_ADDRESS = 'not-an-ip';
      err = '';
      expect(
        await runCli(['sources'], {
          streams: {
            out: vi.fn(),
            err: (s) => {
              err += s;
            },
          },
        }),
      ).toBe(1);
      expect(err).toContain('PUBLISH_ADDRESS');

      // Unauthenticated exposed HOST never logs the API exposure warning in the CLI.
      delete process.env.PUBLISH_ADDRESS;
      process.env.HOST = '0.0.0.0';
      err = '';
      expect(
        await runCli(['sources'], {
          streams: {
            out: vi.fn(),
            err: (s) => {
              err += s;
            },
          },
        }),
      ).toBe(0);
      expect(err).not.toContain('exposed without authentication');
    } finally {
      restore();
    }
  });
});
