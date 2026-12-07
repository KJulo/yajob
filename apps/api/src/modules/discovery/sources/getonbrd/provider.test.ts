import { afterEach, describe, expect, it } from 'vitest';
import type { FullJob, SearchQuery } from '@yajob/shared';
import { readJsonFixture } from '../../../../../test/fixtures.js';
import {
  FakeClock,
  hang,
  respond,
  startMockServer,
  testHttpConfig,
  type MockServer,
} from '../../../../../test/http.js';
import { HttpClient } from '../../../../http/index.js';
import { consumeSearch } from '../../providers/consume-search.js';
import { normalizeGetOnBrdJob, searchResponseSchema } from './parser.js';
import { GetOnBrdProvider } from './provider.js';

const query: SearchQuery = {
  keywords: ['react'],
  location: null,
  workModes: [],
  postedWithinDays: null,
};
const fixture = async () =>
  searchResponseSchema.parse(await readJsonFixture('getonbrd', 'search-jobs-expanded.json'));
let server: MockServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});
const provider = () =>
  new GetOnBrdProvider(
    new HttpClient(
      testHttpConfig({ maxAttempts: 1 }, { sourceOverrides: { getonbrd: { minIntervalMs: 0 } } }),
      { clock: new FakeClock() },
    ),
  );

describe('Get on Board parser', () => {
  it('maps expanded sandbox jobs, including large relationship IDs and remote regions', async () => {
    const parsed = await fixture();
    const jobs = parsed.data.map(normalizeGetOnBrdJob);
    expect(jobs.length).toBeGreaterThan(1);
    const job = jobs.find((j) => j.externalId === 'react-js-engineer-techcom-remote');
    expect(job).toMatchObject({
      workMode: 'remote',
      locations: [{ city: null, region: 'South America', country: null }],
      seniority: { level: 'senior' },
      employmentType: 'full_time',
      salary: { min: 2000, max: 2600, currency: null, period: null },
      published: { precision: 'instant' },
    });
    expect(jobs.some((j) => j.salary === null)).toBe(true);
    expect(jobs.some((j) => j.workMode === 'onsite')).toBe(true);
  });
  it('rejects a changed payload and ignores unrelated null category fields', async () => {
    const parsed = await fixture();
    expect(() =>
      searchResponseSchema.parse({
        ...parsed,
        data: [
          {
            ...parsed.data[0],
            attributes: { ...parsed.data[0]?.attributes, title: 42, category: null },
          },
        ],
      }),
    ).toThrow();
    expect(
      searchResponseSchema.parse({ ...parsed, category: { id: null, name: null } }).data,
    ).toHaveLength(parsed.data.length);
  });
});

describe('Get on Board search', () => {
  it('follows pages, deduplicates, and sends expansions', async () => {
    server = await startMockServer();
    const data = (await fixture()).data;
    server.reply(
      respond(200, JSON.stringify({ data: data.slice(0, 1), meta: { page: 1, total_pages: 2 } })),
      respond(200, JSON.stringify({ data: data.slice(0, 2), meta: { page: 2, total_pages: 2 } })),
    );
    const jobs: FullJob[] = [];
    const signal = new AbortController().signal;
    const result = await consumeSearch(
      provider().search(query, { signal }, server.url()),
      (j) => {
        jobs.push(j);
      },
      signal,
    );
    expect(result).toEqual({ complete: true });
    expect(jobs).toHaveLength(2);
    expect(server.requests).toHaveLength(2);
    expect(server.requests[0]?.path).toContain('per_page=120');
    expect(server.requests[0]?.path).toContain('expand%5B%5D=company');
  });
  it('handles a page beyond a shrinking total', async () => {
    server = await startMockServer();
    const data = (await fixture()).data;
    server.reply(
      respond(200, JSON.stringify({ data: data.slice(0, 1), meta: { page: 1, total_pages: 2 } })),
      respond(200, JSON.stringify({ data: [], meta: { page: 2, total_pages: 1 } })),
    );
    const result = await consumeSearch(
      provider().search(query, { signal: new AbortController().signal }, server.url()),
      () => undefined,
    );
    expect(result).toEqual({ complete: true });
  });
  it('returns partial after a 429', async () => {
    server = await startMockServer();
    const data = (await fixture()).data;
    server.reply(
      respond(200, JSON.stringify({ data: data.slice(0, 1), meta: { page: 1, total_pages: 2 } })),
      respond(429),
    );
    const jobs: FullJob[] = [];
    const result = await consumeSearch(
      provider().search(query, { signal: new AbortController().signal }, server.url()),
      (j) => {
        jobs.push(j);
      },
    );
    expect(jobs).toHaveLength(1);
    expect(result).toMatchObject({ complete: false, reason: 'rate_limited' });
    expect(server.requests).toHaveLength(2);
  });
  it('propagates aborts during a request', async () => {
    server = await startMockServer();
    server.reply(hang);
    const controller = new AbortController();
    const search = provider().search(query, { signal: controller.signal }, server.url());
    const pending = consumeSearch(search, () => undefined, controller.signal);
    setTimeout(() => {
      controller.abort();
    }, 30);
    expect(await pending).toMatchObject({ complete: false, reason: 'aborted' });
  });
  it.each([401, 403])('classifies HTTP %i as fatal', async (status) => {
    server = await startMockServer();
    server.reply(respond(status));
    const result = await consumeSearch(
      provider().search(query, { signal: new AbortController().signal }, server.url()),
      () => undefined,
    );
    expect(result).toMatchObject({ complete: false, reason: 'error', error: { kind: 'fatal' } });
  });
});

it.skipIf(process.env.GETONBRD_SMOKE !== '1')(
  'smoke: fetches a single live page',
  async () => {
    const search = provider().search(query, { signal: new AbortController().signal });
    let count = 0;
    for (let i = 0; i < 3; i += 1) {
      const step = await search.next();
      if (step.done) break;
      count += 1;
      console.log(`${step.value.title} — ${step.value.company.name}`);
    }
    expect(count).toBeGreaterThan(0);
    await search.return({ complete: false, reason: 'budget', error: null });
  },
  30000,
);
