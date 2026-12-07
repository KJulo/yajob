import { ConfigModule } from '@nestjs/config';
import { DiscoveryModule as NestDiscoveryModule } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { NormalizedJob, SearchQuery } from '@yajob/shared';
import { LoggerModule } from 'nestjs-pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { validateEnv } from '../../../../config/env.js';
import { HttpClient, HttpClientModule, LINKEDIN_SOURCE_POLICY } from '../../../../http/index.js';
import { searchContext } from '../../../../../test/fake-job-provider.js';
import { readFixture } from '../../../../../test/fixtures.js';
import {
  FakeClock,
  type MockServer,
  respond,
  startMockServer,
  TEST_USER_AGENT,
  testHttpConfig,
} from '../../../../../test/http.js';
import { consumeSearch } from '../../providers/consume-search.js';
import { isTwoPhaseProvider, type JobProvider } from '../../providers/job-provider.js';
import { JobProviderError, JobSourceDisabledError } from '../../providers/job-provider.errors.js';
import { JobProviderRegistry } from '../../providers/job-provider.registry.js';
import { mergeJobDetail } from '../../providers/merge-job-detail.js';
import { JOB_SOURCE_MODULES } from '../index.js';
import { LinkedInSourceModule } from './linkedin.module.js';
import {
  LINKEDIN_RESTRICTION_NOTICE,
  LinkedInProvider,
  type LinkedInProviderOptions,
} from './linkedin.provider.js';

const BASE_QUERY: SearchQuery = {
  keywords: ['Frontend Developer'],
  location: 'Chile',
  workModes: ['remote'],
  postedWithinDays: 1,
};

function syntheticCard(id: string, title = `Synthetic Role ${id}`, date = '2026-11-01'): string {
  return `
    <li>
      <div class="base-card base-search-card job-search-card" data-entity-urn="urn:li:jobPosting:${id}">
        <a class="base-card__full-link" href="https://cl.linkedin.com/jobs/view/role-${id}?trk=card">
          <span class="sr-only">${title}</span>
        </a>
        <h3 class="base-search-card__title">${title}</h3>
        <h4 class="base-search-card__subtitle">
          <a class="hidden-nested-link" href="https://cl.linkedin.com/company/synthetic-${id}?trk=sub">
            Synthetic Co ${id}
          </a>
        </h4>
        <div class="base-search-card__metadata">
          <span class="job-search-card__location">Santiago, Chile</span>
          <time class="job-search-card__listdate" datetime="${date}">1 week ago</time>
        </div>
      </div>
    </li>
  `;
}

function syntheticListingPage(ids: readonly string[]): string {
  return `<!DOCTYPE html>${ids.map((id) => syntheticCard(id)).join('')}`;
}

describe('LinkedInProvider', () => {
  let server: MockServer;
  let clock: FakeClock;

  beforeEach(async () => {
    clock = new FakeClock();
    server = await startMockServer(clock);
  });

  afterEach(async () => {
    await server.close();
  });

  function createProvider(
    options: Omit<LinkedInProviderOptions, 'baseUrl' | 'clock'> = {},
    registerLinkedInPolicy = true,
  ) {
    const http = new HttpClient(testHttpConfig(), { clock });
    if (registerLinkedInPolicy) {
      http.registerSource('linkedin', LINKEDIN_SOURCE_POLICY);
    }
    const provider = new LinkedInProvider(http, {
      baseUrl: server.url(),
      clock,
      ...options,
    });
    return { http, provider };
  }

  it('declares opt-in restricted metadata and hides fetchDetail by default', () => {
    const { provider } = createProvider();

    expect(provider.metadata).toEqual({
      source: 'linkedin',
      displayName: 'LinkedIn',
      url: 'https://www.linkedin.com/jobs',
      restriction: { notice: LINKEDIN_RESTRICTION_NOTICE },
      serverFilters: ['location', 'postedWithin'],
      staleAfterHours: null,
    });
    expect(provider.metadata.restriction?.notice).toMatch(/User Agreement/i);
    expect(provider.metadata.restriction?.notice).toMatch(/robots\.txt/i);
    expect(provider.metadata.restriction?.notice).toMatch(/blocked/i);
    expect(provider.fetchDetail).toBeUndefined();
    expect(isTwoPhaseProvider(provider as unknown as JobProvider)).toBe(false);
  });

  it('sends expected query params, Accept-Language, honest UA and no cookies, stepping start by 10 until fewer than 10 cards', async () => {
    const page1 = await readFixture(
      'linkedin',
      '2026-12-03-search-frontend-developer-chile-start0.html',
    );
    const page2 = syntheticListingPage(['1000000011', '1000000012', '1000000013']);
    server.reply(
      respond(200, page1, { 'content-type': 'text/html; charset=utf-8' }),
      respond(200, page2, { 'content-type': 'text/html; charset=utf-8' }),
    );

    const { provider } = createProvider();
    const collected: NormalizedJob[] = [];
    const outcome = await consumeSearch(provider.search(BASE_QUERY, searchContext()), (job) => {
      collected.push(job);
    });

    expect(outcome).toEqual({ complete: true });
    expect(collected).toHaveLength(13);
    expect(server.requests).toHaveLength(2);

    const [firstReq, secondReq] = server.requests;
    if (!firstReq || !secondReq) {
      throw new Error('Expected two recorded requests');
    }
    const firstUrl = new URL(firstReq.path, server.url());
    expect(firstUrl.pathname).toBe('/jobs-guest/jobs/api/seeMoreJobPostings/search');
    expect(firstUrl.searchParams.get('keywords')).toBe('Frontend Developer');
    expect(firstUrl.searchParams.get('location')).toBe('Chile');
    expect(firstUrl.searchParams.get('f_TPR')).toBe('r86400');
    expect(firstUrl.searchParams.get('start')).toBe('0');
    expect(firstUrl.searchParams.has('f_WT')).toBe(false);
    expect(firstUrl.searchParams.has('sortBy')).toBe(false);

    const secondUrl = new URL(secondReq.path, server.url());
    expect(secondUrl.searchParams.get('start')).toBe('10');

    // Honest UA, Accept-Language, no cookies, paced by LINKEDIN_SOURCE_POLICY (>= 30 s).
    expect(firstReq.headers['user-agent']).toBe(TEST_USER_AGENT);
    expect(firstReq.headers['accept-language']).toBe('en-US,en;q=0.9');
    expect(firstReq.headers.cookie).toBeUndefined();
    expect(clock.sleeps[0]).toBeGreaterThanOrEqual(30_000);
  });

  it('omits location and f_TPR when query leaves them null', async () => {
    server.reply(respond(200, syntheticListingPage(['1000000001'])));
    const { provider } = createProvider();

    const outcome = await consumeSearch(
      provider.search(
        { keywords: ['TypeScript'], location: null, workModes: [], postedWithinDays: null },
        searchContext(),
      ),
      () => undefined,
    );

    expect(outcome).toEqual({ complete: true });
    const req = server.requests[0];
    if (!req) throw new Error('Expected one recorded request');
    const url = new URL(req.path, server.url());
    expect(url.searchParams.get('keywords')).toBe('TypeScript');
    expect(url.searchParams.has('location')).toBe(false);
    expect(url.searchParams.has('f_TPR')).toBe(false);
    expect(url.searchParams.get('start')).toBe('0');
  });

  it('stops cleanly as complete when LinkedIn answers 400 past the end of results', async () => {
    const page1 = syntheticListingPage(['1', '2', '3', '4', '5', '6', '7', '8', '9', '10']);
    server.reply(respond(200, page1), respond(400, ''));
    const { provider } = createProvider();

    const ids: string[] = [];
    const outcome = await consumeSearch(provider.search(BASE_QUERY, searchContext()), (job) => {
      ids.push(job.externalId);
    });

    expect(outcome).toEqual({ complete: true });
    expect(ids).toHaveLength(10);
    expect(server.requests).toHaveLength(2);
  });

  it('stops as partial with reason "budget" when hitting maxPages on a full page', async () => {
    const page1 = syntheticListingPage(['1', '2', '3', '4', '5', '6', '7', '8', '9', '10']);
    const page2 = syntheticListingPage([
      '11',
      '12',
      '13',
      '14',
      '15',
      '16',
      '17',
      '18',
      '19',
      '20',
    ]);
    server.reply(respond(200, page1), respond(200, page2));

    const { provider } = createProvider({ maxPages: 2 });
    const ids: string[] = [];
    const outcome = await consumeSearch(provider.search(BASE_QUERY, searchContext()), (job) => {
      ids.push(job.externalId);
    });

    expect(outcome).toEqual({ complete: false, reason: 'budget', error: null });
    expect(ids).toHaveLength(20);
    expect(server.requests).toHaveLength(2);
  });

  it('returns complete when the maxPages cap page has fewer than 10 cards', async () => {
    const page1 = syntheticListingPage(['1', '2', '3', '4', '5', '6', '7', '8', '9', '10']);
    const page2 = syntheticListingPage(['11', '12']);
    server.reply(respond(200, page1), respond(200, page2));

    const { provider } = createProvider({ maxPages: 2 });
    const ids: string[] = [];
    const outcome = await consumeSearch(provider.search(BASE_QUERY, searchContext()), (job) => {
      ids.push(job.externalId);
    });

    expect(outcome).toEqual({ complete: true });
    expect(ids).toHaveLength(12);
  });

  it('deduplicates jobs across multiple keywords and stops with budget if keywords remain', async () => {
    server.reply(
      respond(200, syntheticListingPage(['100', '200'])),
      respond(200, syntheticListingPage(['200', '300'])),
    );
    const { provider } = createProvider({ maxPages: 2 });

    const ids: string[] = [];
    const outcome = await consumeSearch(
      provider.search(
        {
          keywords: ['react', 'vue', 'svelte'],
          location: null,
          workModes: [],
          postedWithinDays: null,
        },
        searchContext(),
      ),
      (job) => {
        ids.push(job.externalId);
      },
    );

    expect(ids).toEqual(['100', '200', '300']);
    expect(outcome).toEqual({ complete: false, reason: 'budget', error: null });
    expect(server.requests).toHaveLength(2);
  });

  it('maps 429 to rate_limited immediately without retrying under LINKEDIN_SOURCE_POLICY', async () => {
    server.reply(respond(429, '<html><body>challenge</body></html>'));
    const { provider } = createProvider();

    const outcome = await consumeSearch(
      provider.search(BASE_QUERY, searchContext()),
      () => undefined,
    );

    expect(server.requests).toHaveLength(1);
    expect(outcome.complete).toBe(false);
    if (!outcome.complete) {
      expect(outcome.reason).toBe('rate_limited');
      expect(outcome.error).toBeInstanceOf(JobProviderError);
      const err = outcome.error as JobProviderError;
      expect(err.source).toBe('linkedin');
      expect(err.kind).toBe('rate_limited');
      expect(err.retryAfterMs).toBe(LINKEDIN_SOURCE_POLICY.rateLimitCooldownMs);
    }
  });

  it.each([999, 403])('maps HTTP %i to blocked', async (status) => {
    server.reply(respond(status, 'blocked'));
    const { provider } = createProvider();

    const outcome = await consumeSearch(
      provider.search(BASE_QUERY, searchContext()),
      () => undefined,
    );

    expect(outcome.complete).toBe(false);
    if (!outcome.complete) {
      expect(outcome.reason).toBe('blocked');
      expect(outcome.error).toBeInstanceOf(JobProviderError);
      expect((outcome.error as JobProviderError).kind).toBe('blocked');
    }
  });

  it('maps redirect to /authwall or /uas/login on listing to blocked', async () => {
    server.reply(
      (_req, res) => {
        res.writeHead(302, { location: '/authwall?trk=guest_homepage' });
        res.end();
      },
      respond(200, '<html><head><title>Sign In</title></head><body></body></html>'),
    );
    const { provider } = createProvider();

    const outcome = await consumeSearch(
      provider.search(BASE_QUERY, searchContext()),
      () => undefined,
    );

    expect(outcome.complete).toBe(false);
    if (!outcome.complete) {
      expect(outcome.reason).toBe('blocked');
      expect(outcome.error).toBeInstanceOf(JobProviderError);
      expect((outcome.error as JobProviderError).kind).toBe('blocked');
    }
  });

  it('maps 200 authwall HTML on listing to blocked', async () => {
    server.reply(
      respond(
        200,
        '<html><head><title>LinkedIn Login, Sign in | LinkedIn</title></head><body><form class="login__form"></form></body></html>',
      ),
    );
    const { provider } = createProvider();

    const outcome = await consumeSearch(
      provider.search(BASE_QUERY, searchContext()),
      () => undefined,
    );

    expect(outcome.complete).toBe(false);
    if (!outcome.complete) {
      expect(outcome.reason).toBe('blocked');
    }
  });

  it('maps 5xx errors to transient (partial reason "error")', async () => {
    server.reply(respond(503, 'unavailable'));
    const { provider } = createProvider({}, false);

    const outcome = await consumeSearch(
      provider.search(BASE_QUERY, searchContext()),
      () => undefined,
    );

    expect(outcome.complete).toBe(false);
    if (!outcome.complete) {
      expect(outcome.reason).toBe('error');
      expect(outcome.error).toBeInstanceOf(JobProviderError);
      expect((outcome.error as JobProviderError).kind).toBe('transient');
    }
  });

  it('stops cleanly with reason "aborted" when the caller aborts mid-search, preserving seen jobs', async () => {
    const page1 = syntheticListingPage(['1', '2', '3', '4', '5', '6', '7', '8', '9', '10']);
    const page2 = syntheticListingPage(['11', '12']);
    server.reply(respond(200, page1), respond(200, page2));
    const { provider } = createProvider();

    const controller = new AbortController();
    const seen: string[] = [];
    const outcome = await consumeSearch(
      provider.search(BASE_QUERY, searchContext(controller.signal)),
      (job) => {
        seen.push(job.externalId);
        if (seen.length === 10) {
          controller.abort(new Error('user stopped'));
        }
      },
      controller.signal,
    );

    expect(seen).toHaveLength(10);
    expect(server.requests).toHaveLength(1);
    expect(outcome.complete).toBe(false);
    if (!outcome.complete) {
      expect(outcome.reason).toBe('aborted');
    }
  });

  describe('fetchDetail (when enabled)', () => {
    function requireFetchDetail(provider: LinkedInProvider) {
      if (provider.fetchDetail === undefined) {
        throw new Error('Expected fetchDetail to be enabled');
      }
      return provider.fetchDetail;
    }

    it('fetches and parses full job details and merges listing-only fields', async () => {
      const [listingHtml, detailHtml] = await Promise.all([
        readFixture('linkedin', '2026-12-03-search-frontend-developer-chile-start0.html'),
        readFixture('linkedin', '2026-12-03-job-posting-1000000007-with-recruiter.html'),
      ]);
      server.reply(respond(200, listingHtml), respond(200, detailHtml));

      const { provider } = createProvider({ fetchDetail: true, maxPages: 1 });
      expect(isTwoPhaseProvider(provider as unknown as JobProvider)).toBe(true);
      const fetchDetail = requireFetchDetail(provider);

      const listings: NormalizedJob[] = [];
      await consumeSearch(provider.search(BASE_QUERY, searchContext()), (job) => {
        listings.push(job);
      });
      const card7 = listings.find((job) => job.externalId === '1000000007');
      if (!card7) throw new Error('Expected listing card 1000000007');

      const detailResult = await fetchDetail('1000000007', searchContext());
      expect(detailResult.status).toBe('found');
      if (detailResult.status === 'found') {
        expect(detailResult.job.detailLevel).toBe('full');
        expect(detailResult.job.published).toBeNull();

        const merged = mergeJobDetail(card7, detailResult.job);
        expect(merged.published).toEqual(card7.published);
        expect(merged.seniority).toEqual({ raw: 'Associate', level: 'junior' });
        expect(merged.employmentType).toBe('full_time');
      }

      const detailReq = server.requests[1];
      expect(detailReq?.path).toBe('/jobs-guest/jobs/api/jobPosting/1000000007');
      expect(detailReq?.headers['accept-language']).toBe('en-US,en;q=0.9');
    });

    it('returns { status: "gone" } on 404', async () => {
      server.reply(respond(404, ''));
      const { provider } = createProvider({ fetchDetail: true });
      const fetchDetail = requireFetchDetail(provider);

      const result = await fetchDetail('1000000099', searchContext());

      expect(result).toEqual({ status: 'gone' });
    });

    it('throws blocked on 999, authwall redirect, and authwall HTML', async () => {
      const { provider } = createProvider({ fetchDetail: true });
      const fetchDetail = requireFetchDetail(provider);

      server.reply(respond(999, 'denied'));
      await expect(fetchDetail('1000000011', searchContext())).rejects.toMatchObject({
        name: 'JobProviderError',
        kind: 'blocked',
      });

      server.reply(
        (_req, res) => {
          res.writeHead(302, { location: '/uas/login' });
          res.end();
        },
        respond(200, '<html><title>Sign In</title></html>'),
      );
      await expect(fetchDetail('1000000011', searchContext())).rejects.toMatchObject({
        name: 'JobProviderError',
        kind: 'blocked',
      });

      server.reply(
        respond(
          200,
          '<html><head><meta name="pageKey" content="d_authwall_cold"></head><body></body></html>',
        ),
      );
      await expect(fetchDetail('1000000011', searchContext())).rejects.toMatchObject({
        name: 'JobProviderError',
        kind: 'blocked',
      });
    });

    it('throws rate_limited on 429', async () => {
      server.reply(respond(429, 'challenge'));
      const { provider } = createProvider({ fetchDetail: true });
      const fetchDetail = requireFetchDetail(provider);

      await expect(fetchDetail('1000000011', searchContext())).rejects.toMatchObject({
        name: 'JobProviderError',
        kind: 'rate_limited',
        retryAfterMs: LINKEDIN_SOURCE_POLICY.rateLimitCooldownMs,
      });
    });

    it('throws fatal on non-numeric job ids without hitting the network', async () => {
      const { provider } = createProvider({ fetchDetail: true });
      const fetchDetail = requireFetchDetail(provider);

      await expect(fetchDetail('../evil', searchContext())).rejects.toMatchObject({
        name: 'JobProviderError',
        kind: 'fatal',
      });
      expect(server.requests).toHaveLength(0);
    });

    it('propagates caller abort on fetchDetail', async () => {
      const { provider } = createProvider({ fetchDetail: true });
      const fetchDetail = requireFetchDetail(provider);
      const controller = new AbortController();
      const reason = new Error('cancelled');
      controller.abort(reason);

      await expect(fetchDetail('1000000011', searchContext(controller.signal))).rejects.toBe(
        reason,
      );
      expect(server.requests).toHaveLength(0);
    });
  });
});

describe('LinkedInSourceModule wiring', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  async function bootDiscovery() {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, validate: validateEnv }),
        LoggerModule.forRoot({ pinoHttp: { level: 'silent' } }),
        HttpClientModule,
        NestDiscoveryModule,
        LinkedInSourceModule,
      ],
      providers: [JobProviderRegistry],
    }).compile();
    await moduleRef.init();
    return moduleRef;
  }

  it('registers linkedin as disabled by default and installs LINKEDIN_SOURCE_POLICY on HttpClient', async () => {
    expect(JOB_SOURCE_MODULES).toContain(LinkedInSourceModule);

    const moduleRef = await bootDiscovery();
    try {
      const registry = moduleRef.get(JobProviderRegistry);
      const http = moduleRef.get(HttpClient);

      const status = registry.sources().find(({ metadata }) => metadata.source === 'linkedin');
      expect(status).toBeDefined();
      expect(status?.enabled).toBe(false);
      expect(status?.metadata.restriction?.notice).toBe(LINKEDIN_RESTRICTION_NOTICE);
      expect(() => registry.resolve('linkedin')).toThrow(JobSourceDisabledError);

      expect(http.policyFor('linkedin')).toMatchObject(LINKEDIN_SOURCE_POLICY);
    } finally {
      await moduleRef.close();
    }
  });

  it('enables linkedin and fetchDetail when configured via env and honors HTTP_SOURCE_OVERRIDES', async () => {
    vi.stubEnv('ENABLED_JOB_SOURCES', 'linkedin');
    vi.stubEnv('LINKEDIN_FETCH_DETAIL', 'true');
    vi.stubEnv('HTTP_SOURCE_OVERRIDES', JSON.stringify({ linkedin: { minIntervalMs: 45_000 } }));

    const moduleRef = await bootDiscovery();
    try {
      const registry = moduleRef.get(JobProviderRegistry);
      const http = moduleRef.get(HttpClient);

      const provider = registry.resolve('linkedin');
      expect(provider).toBeInstanceOf(LinkedInProvider);
      expect(isTwoPhaseProvider(provider)).toBe(true);
      expect(http.policyFor('linkedin')).toMatchObject({
        ...LINKEDIN_SOURCE_POLICY,
        minIntervalMs: 45_000,
      });
    } finally {
      await moduleRef.close();
    }
  });
});
