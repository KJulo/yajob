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
import { GETONBRD_SOURCE_POLICY, HttpClient } from '../../../../http/index.js';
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
const provider = (endpoint?: string, clock = new FakeClock()) =>
  new GetOnBrdProvider(
    new HttpClient(
      testHttpConfig({ maxAttempts: 1 }, { sourceOverrides: { getonbrd: { minIntervalMs: 0 } } }),
      { clock },
    ),
    endpoint,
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
  it('validates changed fields while allowing nullable source attributes', async () => {
    const parsed = await fixture();
    const first = parsed.data[0];
    if (!first) throw new Error('Missing fixture');
    expect(() =>
      searchResponseSchema.parse({
        ...parsed,
        data: [{ ...first, attributes: { ...first.attributes, title: 42 } }],
      }),
    ).toThrow();
    const job = normalizeGetOnBrdJob({
      ...first,
      attributes: {
        ...first.attributes,
        seniority: { data: null },
        modality: { data: null },
        remote_modality: null,
        min_salary: null,
        max_salary: null,
        published_at: null,
      },
    });
    expect(job).toMatchObject({
      seniority: null,
      employmentType: null,
      workMode: null,
      salary: null,
      published: null,
    });
    const withNullCategory = searchResponseSchema.parse({
      ...parsed,
      data: [{ ...first, attributes: { ...first.attributes, category_name: null } }],
    });
    const nullCategoryJob = withNullCategory.data[0];
    if (!nullCategoryJob) throw new Error('Missing fixture');
    expect(normalizeGetOnBrdJob(nullCategoryJob)).toEqual(normalizeGetOnBrdJob(first));
  });
  it('escapes plain-text headings, keeps section order and maps optional fields', async () => {
    const first = (await fixture()).data[0];
    if (!first) throw new Error('Missing fixture');
    const job = normalizeGetOnBrdJob({
      ...first,
      links: { public_url: 'https://example.com/jobs/a?tracking=1#hash' },
      attributes: {
        ...first.attributes,
        company: { data: { ...first.attributes.company.data, id: '  ' } },
        description_headline: `Requirements & Skills <Core> "x" 'y'`,
        description: '<p>One</p>',
        functions_headline: 'Role',
        functions: '<p>Two</p>',
        desirable_headline: '',
        desirable: '<p>Three</p>',
        benefits_headline: 'Benefits',
        benefits: '<p>Four</p>',
        projects_headline: 'Projects',
        projects: '<p>Five</p>',
        tags: { data: [{ attributes: { name: ' React ' } }, { attributes: { name: ' ' } }] },
        min_salary: 100,
        max_salary: 200,
        published_at: 1700000000,
      },
    });
    expect(job.url).toBe('https://example.com/jobs/a');
    expect(job.company).toEqual({ name: first.attributes.company.data.attributes.name, url: null });
    expect(job.tags).toEqual(['React']);
    expect(job.salary).toEqual({ raw: null, min: 100, max: 200, currency: null, period: null });
    expect(job.published).toEqual({ at: new Date(1700000000 * 1000), precision: 'instant' });
    expect(job.description?.html).toBe(
      '<h3>Requirements &amp; Skills &lt;Core&gt; &quot;x&quot; &#39;y&#39;</h3><p>One</p><h3>Role</h3><p>Two</p><p>Three</p><h3>Benefits</h3><p>Four</p><h3>Projects</h3><p>Five</p>',
    );
  });
  it('maps seniority and employment keys independently of numeric sandbox IDs', async () => {
    const first = (await fixture()).data[0];
    if (!first) throw new Error('Missing fixture');
    for (const [key, level] of [
      ['no_experience', 'entry'],
      ['junior', 'junior'],
      ['semi_senior', 'mid'],
      ['senior', 'senior'],
      ['expert', 'lead'],
      ['other', null],
    ] as const) {
      const job = normalizeGetOnBrdJob({
        ...first,
        attributes: {
          ...first.attributes,
          seniority: { data: { attributes: { name: 'Label', locale_key: key } } },
        },
      });
      expect(job.seniority).toEqual({ raw: 'Label', level });
    }
    for (const [key, type] of [
      ['full_time', 'full_time'],
      ['part_time', 'part_time'],
      ['freelance', 'contract'],
      ['internship', 'internship'],
      ['other', null],
    ] as const) {
      const job = normalizeGetOnBrdJob({
        ...first,
        attributes: {
          ...first.attributes,
          modality: { data: { attributes: { name: 'Label', locale_key: key } } },
        },
      });
      expect(job.employmentType).toBe(type);
    }
  });
  it('maps work modes, source locations, fallback countries, and company URLs', async () => {
    const parsed = await fixture();
    const first = parsed.data[0];
    if (!first) throw new Error('Missing fixture');
    const jobs = parsed.data.map(normalizeGetOnBrdJob);
    expect(jobs.map((j) => j.workMode)).toEqual(
      expect.arrayContaining(['remote', 'hybrid', 'onsite']),
    );
    expect(jobs.some((j) => j.locations.some((l) => l.city !== null && l.country !== null))).toBe(
      true,
    );
    expect(normalizeGetOnBrdJob(first).company.url).toBe(
      `https://sandbox.getonbrd.dev/companies/${first.attributes.company.data.id}`,
    );
    const empty = { data: [] };
    const attrs = {
      ...first.attributes,
      location_cities: empty,
      location_regions: empty,
      location_tenants: empty,
      countries: ['Remote', 'Chile', ' '],
    };
    expect(normalizeGetOnBrdJob({ ...first, attributes: attrs }).locations).toEqual([
      { city: null, region: null, country: 'Chile' },
    ]);
    expect(
      normalizeGetOnBrdJob({
        ...first,
        attributes: {
          ...attrs,
          location_tenants: { data: [{ attributes: { name: 'Argentina' } }] },
        },
      }).locations,
    ).toEqual([{ city: null, region: null, country: 'Argentina' }]);
    for (const [mode, expected] of [
      ['fully_remote', 'remote'],
      ['remote_local', 'remote'],
      ['temporarily_remote', 'remote'],
      ['hybrid', 'hybrid'],
      ['no_remote', 'onsite'],
      ['', null],
    ] as const) {
      expect(
        normalizeGetOnBrdJob({ ...first, attributes: { ...attrs, remote_modality: mode } })
          .workMode,
      ).toBe(expected);
    }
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
      provider(server.url()).search(query, { signal }),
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
      provider(server.url()).search(query, { signal: new AbortController().signal }),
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
      provider(server.url()).search(query, { signal: new AbortController().signal }),
      (j) => {
        jobs.push(j);
      },
    );
    expect(jobs).toHaveLength(1);
    expect(result).toMatchObject({ complete: false, reason: 'rate_limited' });
    expect(server.requests).toHaveLength(2);
  });
  it('registers the unmodified source policy', () => {
    const http = new HttpClient(testHttpConfig());
    new GetOnBrdProvider(http);
    expect(http.policyFor('getonbrd')).toMatchObject(GETONBRD_SOURCE_POLICY);
    expect(http.policyFor('getonbrd').stopOn429).toBe(false);
  });
  it('deduplicates trimmed keywords and jobs across keywords', async () => {
    server = await startMockServer();
    const data = (await fixture()).data;
    server.reply(
      respond(200, JSON.stringify({ data: data.slice(0, 2), meta: { page: 1, total_pages: 1 } })),
    );
    const jobs: FullJob[] = [];
    const result = await consumeSearch(
      provider(server.url()).search(
        { ...query, keywords: [' react ', 'react', 'node'] },
        { signal: new AbortController().signal },
      ),
      (job) => {
        jobs.push(job);
      },
    );
    expect(result).toEqual({ complete: true });
    expect(server.requests).toHaveLength(2);
    expect(jobs).toHaveLength(2);
    expect(server.requests[1]?.path).toContain('query=node');
  });
  it.each([[[]], [[' ']], [['react', '']]])('rejects empty keyword input %j', async (keywords) => {
    const result = await consumeSearch(
      provider().search({ ...query, keywords }, { signal: new AbortController().signal }),
      () => undefined,
    );
    expect(result).toMatchObject({ complete: false, reason: 'error', error: { kind: 'fatal' } });
  });
  it('completes an empty result and stops partial for an empty page before the reported end', async () => {
    server = await startMockServer();
    server.reply(respond(200, JSON.stringify({ data: [], meta: { page: 1, total_pages: 0 } })));
    expect(
      await consumeSearch(
        provider(server.url()).search(query, { signal: new AbortController().signal }),
        () => undefined,
      ),
    ).toEqual({ complete: true });
    server.reply(respond(200, JSON.stringify({ data: [], meta: { page: 1, total_pages: 5 } })));
    expect(
      await consumeSearch(
        provider(server.url()).search(query, { signal: new AbortController().signal }),
        () => undefined,
      ),
    ).toMatchObject({ complete: false, reason: 'budget' });
  });
  it('bounds a growing result set and returns budget', async () => {
    server = await startMockServer();
    const data = (await fixture()).data.slice(0, 1);
    server.reply((req, res) => {
      const page = Number(new URL(req.url ?? '/', 'http://localhost').searchParams.get('page'));
      res.end(JSON.stringify({ data, meta: { page, total_pages: page + 1 } }));
    });
    const result = await consumeSearch(
      provider(server.url()).search(query, { signal: new AbortController().signal }),
      () => undefined,
    );
    expect(result).toMatchObject({ complete: false, reason: 'budget' });
    expect(server.requests).toHaveLength(100);
  });
  it.each([
    ['malformed JSON', 'not json'],
    ['wrong shape', JSON.stringify({ data: 'wrong', meta: { page: 1, total_pages: 1 } })],
    ['wrong page', JSON.stringify({ data: [], meta: { page: 2, total_pages: 2 } })],
  ])('classifies %s as fatal', async (_name, body) => {
    server = await startMockServer();
    server.reply(respond(200, body));
    const result = await consumeSearch(
      provider(server.url()).search(query, { signal: new AbortController().signal }),
      () => undefined,
    );
    expect(result).toMatchObject({ complete: false, reason: 'error', error: { kind: 'fatal' } });
  });
  it('classifies a Cloudflare challenge as blocked', async () => {
    server = await startMockServer();
    server.reply(respond(200, '<!DOCTYPE html><html>Just a moment... Cloudflare</html>'));
    const result = await consumeSearch(
      provider(server.url()).search(query, { signal: new AbortController().signal }),
      () => undefined,
    );
    expect(result).toMatchObject({
      complete: false,
      reason: 'blocked',
      error: { kind: 'blocked' },
    });
  });
  it.each([
    [422, 'fatal'],
    [500, 'transient'],
  ] as const)('classifies HTTP %i as %s', async (status, kind) => {
    server = await startMockServer();
    server.reply(respond(status));
    const result = await consumeSearch(
      provider(server.url()).search(query, { signal: new AbortController().signal }),
      () => undefined,
    );
    expect(result).toMatchObject({ complete: false, reason: 'error', error: { kind } });
  });
  it('maps timeout and network failures to transient', async () => {
    server = await startMockServer();
    server.reply(hang);
    const endpoint = server.url();
    const client = new HttpClient(
      testHttpConfig(
        { timeoutMs: 30, maxAttempts: 1 },
        { sourceOverrides: { getonbrd: { minIntervalMs: 0 } } },
      ),
    );
    const timed = await consumeSearch(
      new GetOnBrdProvider(client, endpoint).search(query, {
        signal: new AbortController().signal,
      }),
      () => undefined,
    );
    expect(timed).toMatchObject({
      complete: false,
      reason: 'error',
      error: { kind: 'transient', cause: { name: 'TimeoutError' } },
    });
    await server.close();
    server = undefined;
    const failed = await consumeSearch(
      new GetOnBrdProvider(client, endpoint).search(query, {
        signal: new AbortController().signal,
      }),
      () => undefined,
    );
    expect(failed).toMatchObject({
      complete: false,
      reason: 'error',
      error: { kind: 'transient', cause: { name: 'NetworkError' } },
    });
  });
  it('uses the HTTP clock to calculate a rate limit delay', async () => {
    server = await startMockServer();
    server.reply(respond(429));
    const clock = new FakeClock();
    const result = await consumeSearch(
      provider(server.url(), clock).search(query, { signal: new AbortController().signal }),
      () => undefined,
    );
    expect(result).toMatchObject({
      complete: false,
      reason: 'rate_limited',
      error: { retryAfterMs: 10000 },
    });
  });
  it('does not wrap consumer exceptions as provider errors', async () => {
    server = await startMockServer();
    const data = (await fixture()).data.slice(0, 1);
    server.reply(respond(200, JSON.stringify({ data, meta: { page: 1, total_pages: 1 } })));
    const error = new Error('consumer failure');
    const search = provider(server.url()).search(query, { signal: new AbortController().signal });
    await search.next();
    await expect(search.throw(error)).rejects.toBe(error);
  });
  it('propagates aborts during a request', async () => {
    server = await startMockServer();
    server.reply(hang);
    const controller = new AbortController();
    const search = provider(server.url()).search(query, { signal: controller.signal });
    const pending = consumeSearch(search, () => undefined, controller.signal);
    setTimeout(() => {
      controller.abort();
    }, 30);
    expect(await pending).toMatchObject({ complete: false, reason: 'aborted' });
  });
  it.each([
    [401, 'fatal'],
    [403, 'blocked'],
  ] as const)('classifies HTTP %i', async (status, kind) => {
    server = await startMockServer();
    server.reply(respond(status));
    const result = await consumeSearch(
      provider(server.url()).search(query, { signal: new AbortController().signal }),
      () => undefined,
    );
    expect(result).toMatchObject({
      complete: false,
      reason: kind === 'blocked' ? 'blocked' : 'error',
      error: { kind },
    });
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
