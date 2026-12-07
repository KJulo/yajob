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

/**
 * The env defaults, without pacing or a minimum cooldown, so tests that are not about the rate
 * limiter do not wait for it.
 */
export const TEST_POLICY: SourcePolicy = {
  minIntervalMs: 0,
  jitterMs: 0,
  maxConcurrency: 1,
  rateLimitCooldownMs: 0,
  stopOn429: false,
  timeoutMs: 5000,
  maxAttempts: 3,
  retryBaseDelayMs: 1000,
  retryMaxDelayMs: 60_000,
  maxRateLimitRetries: 1,
};

/** A client configuration for tests, with `policy` on top of {@link TEST_POLICY}. */
export function testHttpConfig(
  policy: Partial<SourcePolicy> = {},
  config: Partial<HttpClientConfig> = {},
): HttpClientConfig {
  return {
    userAgent: TEST_USER_AGENT,
    retryStatuses: [429, 500, 502, 503, 504],
    defaultPolicy: { ...TEST_POLICY, ...policy },
    sourceOverrides: {},
    ...config,
  };
}

interface PendingSleep {
  readonly wakeAt: number;
  readonly wake: () => void;
}

/**
 * A clock whose sleeps stay pending until the test moves time forward with `advance`, so tests
 * can act while a request is mid-wait (unlike {@link FakeClock}, where sleeps end at once).
 */
export class ManualClock implements Clock {
  #pending: PendingSleep[] = [];
  randomValue = 0;

  constructor(public time = 0) {}

  now(): number {
    return this.time;
  }

  sleep(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(signal.reason as Error);
        return;
      }
      const sleeper: PendingSleep = {
        wakeAt: this.time + ms,
        wake: () => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        },
      };
      const onAbort = () => {
        this.#pending = this.#pending.filter((pending) => pending !== sleeper);
        reject(signal?.reason as Error);
      };
      this.#pending.push(sleeper);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  random(): number {
    return this.randomValue;
  }

  /** Sleeps still pending. */
  get pendingSleeps(): number {
    return this.#pending.length;
  }

  /** Moves time forward, waking the sleeps that are due and letting their callers run. */
  async advance(ms: number): Promise<void> {
    this.time += ms;
    const due = this.#pending.filter((pending) => pending.wakeAt <= this.time);
    this.#pending = this.#pending.filter((pending) => pending.wakeAt > this.time);
    for (const pending of due) pending.wake();
    await flushPromises();
  }
}

/** Lets pending promise callbacks run. */
export async function flushPromises(): Promise<void> {
  for (let index = 0; index < 20; index += 1) await Promise.resolve();
}
