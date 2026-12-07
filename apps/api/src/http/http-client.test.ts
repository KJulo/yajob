import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  FakeClock,
  hang,
  ManualClock,
  type MockServer,
  RecordingLogger,
  respond,
  startMockServer,
  TEST_USER_AGENT,
  testHttpConfig,
} from '../../test/http.js';
import {
  GETONBRD_SOURCE_POLICY,
  HttpClient,
  type HttpClientConfig,
  HttpStatusError,
  LINKEDIN_SOURCE_POLICY,
  MAX_RETRY_AFTER_MS,
  NetworkError,
  RateLimitedError,
  type SourcePolicy,
  TimeoutError,
} from './index.js';

let clock: FakeClock;
let logger: RecordingLogger;
let server: MockServer;

beforeEach(async () => {
  clock = new FakeClock();
  logger = new RecordingLogger();
  server = await startMockServer(clock);
});

afterEach(async () => {
  await server.close();
});

function createClient(
  policy: Partial<SourcePolicy> = {},
  config: Partial<HttpClientConfig> = {},
): HttpClient {
  return new HttpClient(testHttpConfig(policy, config), { clock, logger });
}

/** Waits (on real I/O) until `condition` holds. */
async function waitFor(condition: () => boolean): Promise<void> {
  for (let tries = 0; !condition(); tries += 1) {
    if (tries > 1000) throw new Error('Condition never became true');
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/** The rejection of `promise`, failing the test if it resolves. */
async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('Expected the promise to reject');
}

describe('HttpClient success path', () => {
  it('returns the status, headers and body, and sends the configured User-Agent', async () => {
    server.reply(respond(200, 'hello', { 'x-test': 'yes' }));

    const response = await createClient().getText('getonbrd', server.url('/jobs'));

    expect(response).toMatchObject({
      status: 200,
      url: server.url('/jobs'),
      body: 'hello',
      attempts: 1,
    });
    expect(response.headers.get('x-test')).toBe('yes');
    expect(server.requests).toHaveLength(1);
    expect(server.requests[0]?.method).toBe('GET');
    expect(server.requests[0]?.headers['user-agent']).toBe(TEST_USER_AGENT);
    expect(clock.sleeps).toEqual([]);
  });

  it('parses JSON and asks for it', async () => {
    server.reply(respond(200, '{"data":[1,2]}', { 'content-type': 'application/json' }));

    const response = await createClient().getJson('getonbrd', server.url('/api'));

    expect(response.body).toEqual({ data: [1, 2] });
    expect(server.requests[0]?.headers.accept).toBe('application/json');
  });

  it("keeps the caller's own Accept header and extra headers", async () => {
    server.reply(respond(200, '{}'));

    await createClient().getJson('getonbrd', server.url('/api'), {
      headers: { Accept: 'application/vnd.test+json', 'Accept-Language': 'en-US' },
    });

    expect(server.requests[0]?.headers.accept).toBe('application/vnd.test+json');
    expect(server.requests[0]?.headers['accept-language']).toBe('en-US');
  });

  it.each(['User-Agent', 'cookie'])('does not let callers set %s', async (name) => {
    const error = await rejectionOf(
      createClient().getText('getonbrd', server.url(), { headers: { [name]: 'x' } }),
    );

    expect(error).toBeInstanceOf(TypeError);
    expect(server.requests).toHaveLength(0);
  });

  it('never sends back cookies the server set', async () => {
    server.reply(respond(200, 'ok', { 'set-cookie': 'session=abc; Path=/' }));
    const client = createClient();

    await client.getText('getonbrd', server.url('/a'));
    await client.getText('getonbrd', server.url('/b'));

    expect(server.requests[1]?.headers.cookie).toBeUndefined();
  });
});

describe('HttpClient on 429', () => {
  it('waits for Retry-After (seconds), retries and succeeds', async () => {
    server.reply(respond(429, '', { 'retry-after': '2' }), respond(200, 'ok'));

    const response = await createClient().getText('getonbrd', server.url());

    expect(response).toMatchObject({ status: 200, body: 'ok', attempts: 2 });
    expect(clock.sleeps).toEqual([2000]);
    expect(server.requests).toHaveLength(2);
  });

  it('waits for Retry-After (HTTP date), retries and succeeds', async () => {
    const retryAt = new Date(clock.time + 5000).toUTCString();
    server.reply(respond(429, '', { 'retry-after': retryAt }), respond(200, 'ok'));

    const response = await createClient().getText('getonbrd', server.url());

    expect(response.attempts).toBe(2);
    expect(clock.sleeps).toEqual([5000]);
  });

  it("waits for the source's cooldown when there is no Retry-After", async () => {
    server.reply(respond(429), respond(200, 'ok'));
    const client = createClient({ rateLimitCooldownMs: 10_000 });

    await client.getText('getonbrd', server.url());

    expect(clock.sleeps).toEqual([10_000]);
  });

  it('waits for the cooldown even when Retry-After is shorter (minimum cooldown)', async () => {
    server.reply(respond(429, '', { 'retry-after': '2' }), respond(200, 'ok'));
    const client = createClient();
    client.registerSource('getonbrd', GETONBRD_SOURCE_POLICY);

    await client.getText('getonbrd', server.url());

    expect(clock.sleeps).toEqual([10_000]);
  });

  it('stops at once on any 429 for a stopOn429 source, even with a short Retry-After', async () => {
    server.reply(respond(429, '', { 'retry-after': '2' }), respond(200));
    const client = createClient();
    client.registerSource('linkedin', LINKEDIN_SOURCE_POLICY);

    const error = await rejectionOf(client.getText('linkedin', server.url()));

    expect(error).toBeInstanceOf(RateLimitedError);
    // The 5 minute minimum cooldown wins over the 2 s Retry-After.
    expect((error as RateLimitedError).retryAt.getTime()).toBe(clock.time + 300_000);
    expect(server.requests).toHaveLength(1);
    expect(clock.sleeps).toEqual([]);
  });

  it('keeps a Retry-After longer than the cooldown', async () => {
    server.reply(respond(429, '', { 'retry-after': '3600' }));
    const client = createClient();
    client.registerSource('linkedin', LINKEDIN_SOURCE_POLICY);

    const error = await rejectionOf(client.getText('linkedin', server.url()));

    expect((error as RateLimitedError).retryAt.getTime()).toBe(clock.time + 3_600_000);
  });

  it('keeps the full source cooldown for later requests, beyond the per-request maximum wait', async () => {
    server.reply(respond(429), respond(200, 'ok'));
    // A 30 s cooldown, but one request accepts to wait 20 s at most.
    const client = createClient({ rateLimitCooldownMs: 30_000, retryMaxDelayMs: 20_000 });
    const start = clock.time;

    const first = await rejectionOf(client.getText('getonbrd', server.url('/first')));
    clock.time += 5000;
    const second = await rejectionOf(client.getText('getonbrd', server.url('/second')));

    expect(first).toMatchObject({ attempts: 1, retryAt: new Date(start + 30_000) });
    // Not sent: 25 s of cooldown are left, more than this request may wait for.
    expect(second).toBeInstanceOf(RateLimitedError);
    expect(second).toMatchObject({ attempts: 0, retryAt: new Date(start + 30_000) });
    expect(server.requests).toHaveLength(1);

    // With 15 s left, a request waits for the whole rest of the cooldown, not less.
    clock.time += 10_000;
    await client.getText('getonbrd', server.url('/third'));
    expect(clock.sleeps).toEqual([15_000]);
    expect(server.requests.at(-1)?.receivedAt).toBe(start + 30_000);
  });

  it('fails a request queued behind a 429 instead of sending it during the cooldown', async () => {
    server.reply(respond(429), respond(200));
    const client = createClient();
    client.registerSource('linkedin', { ...LINKEDIN_SOURCE_POLICY, minIntervalMs: 0, jitterMs: 0 });

    const [first, second] = await Promise.allSettled([
      client.getText('linkedin', server.url('/first')),
      client.getText('linkedin', server.url('/second')),
    ]);

    expect(first).toMatchObject({ status: 'rejected', reason: { attempts: 1 } });
    expect(second).toMatchObject({ status: 'rejected', reason: { attempts: 0 } });
    expect((second as PromiseRejectedResult).reason).toBeInstanceOf(RateLimitedError);
    expect(server.requests.map((request) => request.path)).toEqual(['/first']);
  });

  it('clamps a huge Retry-After to 24 hours instead of failing on an invalid date', async () => {
    server.reply(respond(429, '', { 'retry-after': '9'.repeat(400) }));

    const error = await rejectionOf(createClient().getText('getonbrd', server.url()));

    expect(error).toBeInstanceOf(RateLimitedError);
    expect((error as RateLimitedError).retryAt.getTime()).toBe(clock.time + MAX_RETRY_AFTER_MS);
  });

  it('holds back a mid-sleep request when a concurrent request hits 429', async () => {
    const manual = new ManualClock(clock.time);
    server.reply(respond(429, '', { 'retry-after': '300' }), respond(200, 'ok'));
    const client = new HttpClient(
      testHttpConfig({
        maxConcurrency: 2,
        minIntervalMs: 1000,
        retryMaxDelayMs: 60_000,
        stopOn429: true,
      }),
      { clock: manual },
    );

    const first = rejectionOf(client.getText('getonbrd', server.url('/first')));
    const second = rejectionOf(client.getText('getonbrd', server.url('/second')));
    // `/first` completes with 429 and sets a 300 s cooldown while `/second` is mid-sleep (1 s).
    const firstError = await first;
    expect(firstError).toBeInstanceOf(RateLimitedError);
    expect(manual.pendingSleeps).toBe(1);

    await manual.advance(1000);
    const secondError = await second;
    expect(secondError).toBeInstanceOf(RateLimitedError);
    expect(secondError).toMatchObject({
      attempts: 0,
      retryAt: new Date(clock.time + 300_000),
    });
    expect(server.requests.map((request) => request.path)).toEqual(['/first']);
  });

  it('holds back the other requests of the source, and only of that source', async () => {
    const manual = new ManualClock(clock.time);
    server.reply(respond(429, '', { 'retry-after': '3' }), respond(200, 'ok'));
    const client = new HttpClient(testHttpConfig(), { clock: manual });

    const first = client.getText('getonbrd', server.url('/first'));
    const second = client.getText('getonbrd', server.url('/second'));
    // `/first` is waiting to retry and `/second`, queued behind it, waits for the cooldown.
    await waitFor(() => manual.pendingSleeps === 2);
    expect(server.requests.map((request) => request.path)).toEqual(['/first']);

    // Another source is not held back.
    await client.getText('linkedin', server.url('/other-source'));
    expect(server.requests).toHaveLength(2);

    await manual.advance(3000);
    await Promise.all([first, second]);
    expect(server.requests.map((request) => request.path).sort()).toEqual([
      '/first',
      '/first',
      '/other-source',
      '/second',
    ]);
  });

  it('gives up with RateLimitedError after repeated 429s', async () => {
    server.reply(respond(429, '', { 'retry-after': '2' }));
    const start = clock.time;

    const error = await rejectionOf(createClient().getText('getonbrd', server.url('/jobs')));

    expect(error).toBeInstanceOf(RateLimitedError);
    const rateLimited = error as RateLimitedError;
    expect(rateLimited).toBeInstanceOf(HttpStatusError);
    expect(rateLimited.status).toBe(429);
    expect(rateLimited.source).toBe('getonbrd');
    expect(rateLimited.attempts).toBe(2);
    // One wait of 2 s, then the second 429 asks for 2 more seconds.
    expect(rateLimited.retryAt.getTime()).toBe(start + 4000);
    expect(server.requests).toHaveLength(2);
  });

  it('does not wait at all when the cooldown is longer than the maximum delay', async () => {
    server.reply(respond(429));
    const client = createClient({ retryMaxDelayMs: 60_000, rateLimitCooldownMs: 300_000 });

    const error = await rejectionOf(client.getText('linkedin', server.url()));

    expect(error).toBeInstanceOf(RateLimitedError);
    expect((error as RateLimitedError).retryAt.getTime()).toBe(clock.time + 300_000);
    expect(clock.sleeps).toEqual([]);
    expect(server.requests).toHaveLength(1);
  });

  it('does not wait when Retry-After is longer than the maximum delay', async () => {
    server.reply(respond(429, '', { 'retry-after': '3600' }));

    const error = await rejectionOf(createClient().getText('getonbrd', server.url()));

    expect((error as RateLimitedError).retryAt.getTime()).toBe(clock.time + 3_600_000);
    expect(server.requests).toHaveLength(1);
  });

  it('retries no 429 when maxRateLimitRetries is 0', async () => {
    server.reply(respond(429, '', { 'retry-after': '1' }), respond(200));

    const error = await rejectionOf(
      createClient({ maxRateLimitRetries: 0 }).getText('getonbrd', server.url()),
    );

    expect(error).toBeInstanceOf(RateLimitedError);
    expect(server.requests).toHaveLength(1);
  });
});

describe('HttpClient on 5xx and 4xx', () => {
  it('retries 5xx with exponential backoff and full jitter, then succeeds', async () => {
    server.reply(respond(500), respond(502), respond(200, 'ok'));
    clock.randomValue = 0.5;

    const response = await createClient().getText('getonbrd', server.url());

    expect(response.attempts).toBe(3);
    // random() * min(max, 1000 * 2^(attempt - 1)): 0.5 * 1000, then 0.5 * 2000.
    expect(clock.sleeps).toEqual([500, 1000]);
  });

  it('caps the backoff at the maximum delay', async () => {
    server.reply(respond(503), respond(503), respond(200));
    clock.randomValue = 0.999;

    await createClient({ retryBaseDelayMs: 5000, retryMaxDelayMs: 6000 }).getText(
      'getonbrd',
      server.url(),
    );

    expect(clock.sleeps).toEqual([4995, 5994]);
  });

  it('honors Retry-After on a 503', async () => {
    server.reply(respond(503, '', { 'retry-after': '7' }), respond(200));

    await createClient().getText('getonbrd', server.url());

    expect(clock.sleeps).toEqual([7000]);
  });

  it('throws HttpStatusError once the attempts run out', async () => {
    server.reply(respond(503));

    const error = await rejectionOf(createClient().getText('getonbrd', server.url()));

    expect(error).toBeInstanceOf(HttpStatusError);
    expect(error).not.toBeInstanceOf(RateLimitedError);
    expect(error).toMatchObject({ status: 503, attempts: 3 });
    expect(server.requests).toHaveLength(3);
  });

  it.each([400, 401, 403, 404, 410])('does not retry %i', async (status) => {
    server.reply(respond(status));

    const error = await rejectionOf(createClient().getText('linkedin', server.url()));

    expect(error).toBeInstanceOf(HttpStatusError);
    expect(error).toMatchObject({ status, attempts: 1 });
    expect(server.requests).toHaveLength(1);
    expect(clock.sleeps).toEqual([]);
  });

  it('does not retry a 5xx missing from the retry list', async () => {
    server.reply(respond(501), respond(200));

    const error = await rejectionOf(createClient().getText('getonbrd', server.url()));

    expect(error).toMatchObject({ status: 501, attempts: 1 });
  });

  it('never retries a request that is not idempotent', async () => {
    server.reply(respond(503), respond(200));

    const error = await rejectionOf(
      createClient().request('getonbrd', server.url(), { method: 'POST', body: '{}' }),
    );

    expect(error).toMatchObject({ status: 503, attempts: 1 });
    expect(server.requests).toHaveLength(1);
  });
});

describe('HttpClient timeouts, network errors and cancellation', () => {
  it('times out a request that gets no answer, and retries it', async () => {
    server.reply(hang);

    const error = await rejectionOf(
      createClient({ maxAttempts: 2 }).getText('getonbrd', server.url(), { timeoutMs: 50 }),
    );

    expect(error).toBeInstanceOf(TimeoutError);
    expect(error).toMatchObject({ timeoutMs: 50, attempts: 2 });
    expect(server.requests).toHaveLength(2);
  });

  it('times out a body that never finishes', async () => {
    server.reply((_request, response) => {
      response.writeHead(200);
      response.write('partial');
    });

    const error = await rejectionOf(
      createClient({ maxAttempts: 1, timeoutMs: 50 }).getText('getonbrd', server.url()),
    );

    expect(error).toBeInstanceOf(TimeoutError);
  });

  it('wraps connection failures in NetworkError after retrying', async () => {
    const closed = await startMockServer();
    const url = closed.url();
    await closed.close();

    const error = await rejectionOf(createClient().getText('getonbrd', url));

    expect(error).toBeInstanceOf(NetworkError);
    expect(error).toMatchObject({ attempts: 3 });
    expect((error as NetworkError).message).toMatch(/ECONNREFUSED/);
    expect(clock.sleeps).toHaveLength(2);
  });

  it("rejects with the caller's abort reason, without retrying", async () => {
    const controller = new AbortController();
    server.reply(() => {
      controller.abort();
    });

    const error = await rejectionOf(
      createClient().getText('getonbrd', server.url(), { signal: controller.signal }),
    );

    expect(error).toBeInstanceOf(DOMException);
    expect((error as DOMException).name).toBe('AbortError');
    expect(server.requests).toHaveLength(1);
  });

  it('sends nothing when the signal is already aborted', async () => {
    const error = await rejectionOf(
      createClient().getText('getonbrd', server.url(), { signal: AbortSignal.abort() }),
    );

    expect((error as DOMException).name).toBe('AbortError');
    expect(server.requests).toHaveLength(0);
  });

  it('stops waiting between attempts when the caller aborts, preserving signal.reason', async () => {
    const manual = new ManualClock(0);
    const controller = new AbortController();
    const reason = new Error('shutdown requested');
    server.reply(respond(503), respond(200));
    const client = new HttpClient(testHttpConfig(), { clock: manual, logger });

    const pending = rejectionOf(
      client.getText('getonbrd', server.url(), { signal: controller.signal }),
    );
    await waitFor(() => manual.pendingSleeps === 1);
    controller.abort(reason);

    expect(await pending).toBe(reason);
    expect(manual.pendingSleeps).toBe(0);
    expect(server.requests).toHaveLength(1);
  });
});

describe('HttpClient rate limiting', () => {
  const paced = { minIntervalMs: 500, jitterMs: 0, maxConcurrency: 1 };

  function arrivals(): number[] {
    const first = server.requests[0]?.receivedAt ?? 0;
    return server.requests.map((request) => (request.receivedAt ?? 0) - first);
  }

  it('spaces sequential requests to a source by its minimum interval', async () => {
    const client = createClient();
    client.registerSource('getonbrd', paced);

    for (const path of ['/1', '/2', '/3']) await client.getText('getonbrd', server.url(path));

    expect(arrivals()).toEqual([0, 500, 1000]);
  });

  it('runs concurrent requests to a source one at a time, in order', async () => {
    const client = createClient();
    client.registerSource('getonbrd', paced);

    await Promise.all(
      ['/1', '/2', '/3'].map((path) => client.getText('getonbrd', server.url(path))),
    );

    expect(server.requests.map((request) => request.path)).toEqual(['/1', '/2', '/3']);
    expect(arrivals()).toEqual([0, 500, 1000]);
  });

  it('adds jitter to the interval', async () => {
    clock.randomValue = 0.25;
    const client = createClient();
    client.registerSource('linkedin', { ...paced, minIntervalMs: 30_000, jitterMs: 10_000 });

    await client.getText('linkedin', server.url('/1'));
    await client.getText('linkedin', server.url('/2'));

    expect(arrivals()).toEqual([0, 32_500]);
  });

  it('paces each source independently', async () => {
    const client = createClient();
    client.registerSource('getonbrd', paced);
    client.registerSource('linkedin', { ...paced, minIntervalMs: 30_000 });

    await client.getText('linkedin', server.url('/linkedin-1'));
    await client.getText('getonbrd', server.url('/getonbrd-1'));
    await client.getText('getonbrd', server.url('/getonbrd-2'));
    await client.getText('linkedin', server.url('/linkedin-2'));

    // getonbrd never waits for linkedin; linkedin-2 waits 30 s after linkedin-1, not after getonbrd.
    expect(arrivals()).toEqual([0, 0, 500, 30_000]);
  });

  it('uses the default policy for a source nobody registered', async () => {
    const client = createClient({ minIntervalMs: 1000 });

    await client.getText('unknown', server.url('/1'));
    await client.getText('unknown', server.url('/2'));

    expect(arrivals()).toEqual([0, 1000]);
  });

  it('paces retries too', async () => {
    server.reply(respond(503), respond(200));
    clock.randomValue = 0.1; // backoff: 100 ms, shorter than the 500 ms interval.
    const client = createClient();
    client.registerSource('getonbrd', paced);

    await client.getText('getonbrd', server.url());

    expect(arrivals()).toEqual([0, 500]);
  });

  it("rejects with the caller's reason while waiting for its turn, without sending", async () => {
    const manual = new ManualClock(0);
    const client = new HttpClient(testHttpConfig({ minIntervalMs: 1000 }), { clock: manual });
    await client.getText('getonbrd', server.url('/first'));
    const controller = new AbortController();
    const reason = new Error('run cancelled');

    const second = rejectionOf(
      client.getText('getonbrd', server.url('/second'), { signal: controller.signal }),
    );
    await Promise.resolve();
    controller.abort(reason);

    expect(await second).toBe(reason);
    expect(manual.pendingSleeps).toBe(0);
    expect(server.requests).toHaveLength(1);
  });
});

describe('HttpClient source registration', () => {
  it('merges the default policy, the registered preset and the operator overrides, in that order', () => {
    const client = createClient(
      { maxAttempts: 4 },
      { sourceOverrides: { linkedin: { minIntervalMs: 60_000 } } },
    );
    client.registerSource('linkedin', LINKEDIN_SOURCE_POLICY);

    expect(client.policyFor('linkedin')).toEqual({
      ...testHttpConfig().defaultPolicy,
      ...LINKEDIN_SOURCE_POLICY,
      maxAttempts: 4, // Default: the preset does not set it.
      minIntervalMs: 60_000, // Override: wins over the preset's 30 s.
    });
    expect(client.policyFor('other')).toEqual({
      ...testHttpConfig().defaultPolicy,
      maxAttempts: 4,
    });
  });

  it('applies overrides to sources nobody registered', () => {
    const client = createClient({}, { sourceOverrides: { custom: { maxConcurrency: 3 } } });

    expect(client.policyFor('custom').maxConcurrency).toBe(3);
  });

  it('rejects an invalid preset or an empty source key', () => {
    const client = createClient();

    expect(() => {
      client.registerSource('getonbrd', { minIntervalMs: -1 });
    }).toThrow();
    expect(() => {
      client.registerSource('getonbrd', { maxConcurrency: 0 });
    }).toThrow();
    expect(() => {
      client.registerSource(' ', {});
    }).toThrow(TypeError);
  });

  it('applies a preset registered after the source was first used', async () => {
    const client = createClient();
    await client.getText('getonbrd', server.url('/1'));
    client.registerSource('getonbrd', { minIntervalMs: 2000 });

    await client.getText('getonbrd', server.url('/2'));
    await client.getText('getonbrd', server.url('/3'));

    expect(clock.sleeps).toEqual([2000]);
  });
});

describe('HttpClient logging', () => {
  it('logs one line per attempt with source, method, redacted URL, status, latency and attempt', async () => {
    server.reply(
      (_request, response) => {
        clock.time += 120; // Simulated latency.
        respond(503)(_request, response);
      },
      respond(200, 'secret body'),
    );

    await createClient().getText('getonbrd', server.url('/search?query=react&api_key=hunter2'));

    const url = server.url('/search?query=react&api_key=%5BREDACTED%5D');
    expect(logger.entries).toEqual([
      {
        level: 'warn',
        message: 'HTTP request failed; retrying',
        fields: {
          source: 'getonbrd',
          method: 'GET',
          url,
          attempt: 1,
          status: 503,
          latencyMs: 120,
          retryInMs: 500,
        },
      },
      {
        level: 'info',
        message: 'HTTP request',
        fields: { source: 'getonbrd', method: 'GET', url, attempt: 2, status: 200, latencyMs: 0 },
      },
    ]);
    const logged = JSON.stringify(logger.entries);
    expect(logged).not.toContain('hunter2');
    expect(logged).not.toContain('secret body');
    expect(logged).not.toContain(TEST_USER_AGENT);
  });

  it('logs the next attempt time when it gives up on a 429', async () => {
    server.reply(respond(429, '', { 'retry-after': '120' }));

    await rejectionOf(createClient().getText('linkedin', server.url()));

    expect(logger.entries).toEqual([
      expect.objectContaining({
        level: 'warn',
        message: 'HTTP request rate limited; giving up',
        fields: expect.objectContaining({
          status: 429,
          retryAt: new Date(clock.time + 120_000).toISOString(),
        }) as unknown,
      }),
    ]);
  });

  it('logs network failures with the error message', async () => {
    server.reply(hang);

    await rejectionOf(
      createClient({ maxAttempts: 1, timeoutMs: 20 }).getText('getonbrd', server.url()),
    );

    expect(logger.entries).toEqual([
      expect.objectContaining({
        level: 'warn',
        message: 'HTTP request failed',
        fields: expect.objectContaining({
          error: 'getonbrd did not answer within 20 ms',
        }) as unknown,
      }),
    ]);
  });
});
