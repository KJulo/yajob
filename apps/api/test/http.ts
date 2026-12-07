import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import type { Clock, HttpClientConfig, HttpLogger, SourcePolicy } from '../src/http/index.js';

/** A request the mock server received. */
export interface RecordedRequest {
  readonly method: string;
  readonly path: string;
  readonly headers: IncomingMessage['headers'];
  /** `clock.now()` when it arrived, if the server was given a clock. */
  readonly receivedAt: number | undefined;
}

export type MockHandler = (request: IncomingMessage, response: ServerResponse) => void;

export interface MockServer {
  /** Absolute URL of `path` on the server. */
  url(path?: string): string;
  /** Requests received so far, in order. */
  readonly requests: RecordedRequest[];
  /** Answers the next requests with these handlers, in order; the last one repeats. */
  reply(...handlers: MockHandler[]): void;
  close(): Promise<void>;
}

/**
 * A real HTTP server on a random local port, so the client is tested through Node's actual
 * `fetch` (undici): headers, timeouts, aborts and sockets behave as in production.
 */
export async function startMockServer(clock?: Clock): Promise<MockServer> {
  const requests: RecordedRequest[] = [];
  let handlers: MockHandler[] = [respond(200, 'ok')];
  let served = 0;

  const server = createServer((request, response) => {
    requests.push({
      method: request.method ?? '',
      path: request.url ?? '',
      headers: request.headers,
      receivedAt: clock?.now(),
    });
    const handler = handlers[Math.min(served, handlers.length - 1)] ?? respond(200, 'ok');
    served += 1;
    handler(request, response);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: (path = '/') => `http://127.0.0.1:${String(port)}${path}`,
    requests,
    reply: (...next) => {
      handlers = next;
      served = 0;
    },
    close: async () => {
      // Hanging handlers (timeout tests) keep sockets open; drop them so `close` resolves.
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      });
    },
  };
}

/** Answers with a status, a body and optional headers. */
export function respond(
  status: number,
  body = '',
  headers: Record<string, string> = {},
): MockHandler {
  return (_request, response) => {
    response.writeHead(status, { 'content-type': 'text/plain', ...headers });
    response.end(body);
  };
}

/** Never answers, until the connection is dropped. */
export const hang: MockHandler = () => undefined;

/**
 * A clock that never really waits: `sleep` records the wait and moves the time forward at once.
 * Exact as long as one request sleeps at a time, which is how the client's limiter works.
 */
export class FakeClock implements Clock {
  /** Waits requested through `sleep`, in order. */
  readonly sleeps: number[] = [];
  /** Value returned by `random()`. */
  randomValue = 0.5;

  /** Starts on a whole second, so HTTP dates (second precision) convert exactly. */
  constructor(public time = Date.UTC(2026, 11, 7, 12, 0, 0)) {}

  now(): number {
    return this.time;
  }

  async sleep(ms: number, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    this.sleeps.push(ms);
    this.time += ms;
    await Promise.resolve();
  }

  random(): number {
    return this.randomValue;
  }
}

export interface LogEntry {
  readonly level: 'info' | 'warn';
  readonly fields: Record<string, unknown>;
  readonly message: string;
}

/** Collects what the client logs. */
export class RecordingLogger implements HttpLogger {
  readonly entries: LogEntry[] = [];

  info(fields: object, message: string): void {
    this.entries.push({ level: 'info', fields: { ...fields }, message });
  }

  warn(fields: object, message: string): void {
    this.entries.push({ level: 'warn', fields: { ...fields }, message });
  }
}

export const TEST_USER_AGENT = 'YaJob/0.0.0-test (+https://github.com/KJulo/yajob)';

/** No pacing, so tests that are not about the rate limiter do not wait for it. */
export const UNPACED: SourcePolicy = {
  minIntervalMs: 0,
  jitterMs: 0,
  maxConcurrency: 1,
  rateLimitCooldownMs: 30_000,
};

/** A client configuration for tests: the env defaults, without pacing. */
export function testHttpConfig(overrides: Partial<HttpClientConfig> = {}): HttpClientConfig {
  return {
    userAgent: TEST_USER_AGENT,
    timeoutMs: 5000,
    maxAttempts: 3,
    retryBaseDelayMs: 1000,
    retryMaxDelayMs: 60_000,
    retryStatuses: [429, 500, 502, 503, 504],
    maxRateLimitRetries: 1,
    defaultSource: UNPACED,
    sources: {},
    ...overrides,
  };
}
