import { NormalizedJobSchema } from '@yajob/shared';
import { describe, expect, it } from 'vitest';

import { readFixture } from '../../../../../test/fixtures.js';
import { mergeJobDetail } from '../../providers/merge-job-detail.js';
import {
  isLinkedInAuthwallHtml,
  isLinkedInAuthwallUrl,
  LinkedInDetailParseError,
  normalizeLinkedInCompanyUrl,
  normalizeLinkedInJobUrl,
  parseLinkedInDate,
  parseLinkedInDetail,
  parseLinkedInEmploymentType,
  parseLinkedInListing,
  parseLinkedInLocation,
  parseLinkedInSalary,
  parseLinkedInSeniority,
} from './linkedin.parser.js';

describe('LinkedIn parser (fixtures)', () => {
  it('parses all 10 cards from the synthetic search listing fixture', async () => {
    const html = await readFixture(
      'linkedin',
      '2026-12-03-search-frontend-developer-chile-start0.html',
    );

    const { jobs, cardCount } = parseLinkedInListing(html);

    expect(cardCount).toBe(10);
    expect(jobs).toHaveLength(10);
    for (const job of jobs) {
      expect(() => NormalizedJobSchema.parse(job)).not.toThrow();
      expect(job.source).toBe('linkedin');
      expect(job.detailLevel).toBe('listing');
      expect(job.workMode).toBeNull();
      expect(job.seniority).toBeNull();
      expect(job.employmentType).toBeNull();
      expect(job.description).toBeNull();
      expect(job.tags).toEqual([]);
    }

    expect(jobs.map((job) => job.externalId)).toEqual([
      '1000000001',
      '1000000002',
      '1000000003',
      '1000000004',
      '1000000005',
      '1000000006',
      '1000000007',
      '1000000008',
      '1000000009',
      '1000000010',
    ]);

    // Card 1: 2-segment location, standard listdate, tracking params stripped from URLs.
    expect(jobs[0]).toEqual({
      source: 'linkedin',
      externalId: '1000000001',
      url: 'https://www.linkedin.com/jobs/view/1000000001',
      detailLevel: 'listing',
      title: 'React/Next.js Developer - Remote Work | REF#000001',
      company: {
        name: 'Acme Digital',
        url: 'https://www.linkedin.com/company/acme-digital',
      },
      locationRaw: 'Santiago Metropolitan Region, Chile',
      locations: [{ city: null, region: 'Santiago Metropolitan Region', country: 'Chile' }],
      workMode: null,
      seniority: null,
      employmentType: null,
      salary: null,
      description: null,
      tags: [],
      published: { at: new Date('2026-11-17T00:00:00.000Z'), precision: 'day' },
    });

    // Card 2: country-only location ("Chile").
    expect(jobs[1]?.locationRaw).toBe('Chile');
    expect(jobs[1]?.locations).toEqual([{ city: null, region: null, country: 'Chile' }]);
    expect(jobs[1]?.published).toEqual({
      at: new Date('2026-12-01T00:00:00.000Z'),
      precision: 'day',
    });

    // Card 3: country subdomain `ch.linkedin.com` normalized to `www.linkedin.com`, internal whitespace collapsed.
    expect(jobs[2]?.company).toEqual({
      name: 'Globex Consulting | Part of Initech',
      url: 'https://www.linkedin.com/company/globexconsulting',
    });
    expect(jobs[2]?.locations).toEqual([
      { city: 'Santiago', region: 'Santiago Metropolitan Region', country: 'Chile' },
    ]);

    // Card 5: `es.linkedin.com` normalized to `www.linkedin.com`, 3-segment location.
    expect(jobs[4]?.company.url).toBe('https://www.linkedin.com/company/vandelay');
    expect(jobs[4]?.locations).toEqual([
      { city: 'Las Condes', region: 'Santiago Metropolitan Region', country: 'Chile' },
    ]);

    // Card 7: recent posting uses `job-search-card__listdate--new` instead of `job-search-card__listdate`.
    expect(jobs[6]?.published).toEqual({
      at: new Date('2026-12-02T00:00:00.000Z'),
      precision: 'day',
    });
  });

  it('parses the detail fixture with salary, criteria and rich description', async () => {
    const html = await readFixture(
      'linkedin',
      '2026-12-03-job-posting-1000000011-with-salary.html',
    );

    const job = parseLinkedInDetail(html, '1000000011');

    expect(() => NormalizedJobSchema.parse(job)).not.toThrow();
    expect(job).toMatchObject({
      source: 'linkedin',
      externalId: '1000000011',
      url: 'https://www.linkedin.com/jobs/view/1000000011',
      detailLevel: 'full',
      title: 'Staff Frontend Engineer',
      company: {
        name: 'Fixture AI',
        url: 'https://www.linkedin.com/company/fixture-ai',
      },
      locationRaw: 'Berlin, Berlin, Germany',
      locations: [{ city: 'Berlin', region: 'Berlin', country: 'Germany' }],
      workMode: null,
      seniority: { raw: 'Not Applicable', level: null },
      employmentType: 'full_time',
      salary: {
        raw: '€70,000.00/yr - €90,000.00/yr',
        min: 70_000,
        max: 90_000,
        currency: 'EUR',
        period: 'year',
      },
      tags: [],
      published: null,
    });

    expect(job.description?.html).toContain('<strong>About Fixture AI<br><br></strong>');
    expect(job.description?.text).toContain(
      'About Fixture AI\n\nFixture AI is a fictional company',
    );
    expect(job.description?.text).toContain(
      'Build and maintain frontend features end-to-end.\nWork with Product, Design and Backend on new ideas.',
    );
  });

  it('parses the detail fixture with recruiter block without keeping any personal data and merges cleanly onto its listing card', async () => {
    const [listingHtml, detailHtml] = await Promise.all([
      readFixture('linkedin', '2026-12-03-search-frontend-developer-chile-start0.html'),
      readFixture('linkedin', '2026-12-03-job-posting-1000000007-with-recruiter.html'),
    ]);

    const listing = parseLinkedInListing(listingHtml).jobs.find(
      (job) => job.externalId === '1000000007',
    );
    expect(listing).toBeDefined();

    const detail = parseLinkedInDetail(detailHtml, '1000000007');
    expect(() => NormalizedJobSchema.parse(detail)).not.toThrow();
    expect(detail).toMatchObject({
      source: 'linkedin',
      externalId: '1000000007',
      url: 'https://www.linkedin.com/jobs/view/1000000007',
      detailLevel: 'full',
      title: 'Front-end Engineer (Svelte + TypeScript)',
      company: {
        name: 'Fixturely, Inc.',
        url: 'https://www.linkedin.com/company/fixturely-com',
      },
      locationRaw: 'Santiago, Santiago Metropolitan Region, Chile',
      locations: [{ city: 'Santiago', region: 'Santiago Metropolitan Region', country: 'Chile' }],
      workMode: null,
      seniority: { raw: 'Associate', level: 'junior' },
      employmentType: 'full_time',
      salary: null,
      tags: [],
      published: null,
    });

    // Recruiter name and profile link must never appear anywhere in the normalized job.
    const serialized = JSON.stringify(detail);
    expect(serialized).not.toContain('Redacted Recruiter');
    expect(serialized).not.toContain('redacted-recruiter');
    expect(serialized).not.toContain('/in/');

    // Merging preserves the listing's day-precision published date while enriching detail fields.
    if (listing === undefined) {
      throw new Error('Expected listing card 1000000007 to exist');
    }
    const merged = mergeJobDetail(listing, detail);
    expect(() => NormalizedJobSchema.parse(merged)).not.toThrow();
    expect(merged.detailLevel).toBe('full');
    expect(merged.published).toEqual({
      at: new Date('2026-12-02T00:00:00.000Z'),
      precision: 'day',
    });
    expect(merged.seniority).toEqual({ raw: 'Associate', level: 'junior' });
    expect(merged.employmentType).toBe('full_time');
    expect(merged.description?.text).toContain('Acerca de Fixturely');
  });
});

describe('LinkedIn normalization helpers', () => {
  it('builds canonical job URLs from numeric ids', () => {
    expect(normalizeLinkedInJobUrl('1000000001')).toBe(
      'https://www.linkedin.com/jobs/view/1000000001',
    );
  });

  it('normalizes LinkedIn company URLs and strips country subdomains and tracking params', () => {
    expect(
      normalizeLinkedInCompanyUrl(
        'https://cl.linkedin.com/company/initrode-chile/?trk=public_jobs_topcard-org-name#section',
      ),
    ).toBe('https://www.linkedin.com/company/initrode-chile');
    expect(normalizeLinkedInCompanyUrl('http://de.linkedin.com/company/fixture-ai?trk=abc')).toBe(
      'https://www.linkedin.com/company/fixture-ai',
    );
    expect(normalizeLinkedInCompanyUrl('https://linkedin.com/company/acme')).toBe(
      'https://www.linkedin.com/company/acme',
    );
    expect(normalizeLinkedInCompanyUrl('javascript:alert(1)')).toBeNull();
    expect(normalizeLinkedInCompanyUrl('not a url')).toBeNull();
    expect(normalizeLinkedInCompanyUrl(undefined)).toBeNull();
  });

  it.each([
    [
      '€70,000.00/yr - €90,000.00/yr',
      {
        raw: '€70,000.00/yr - €90,000.00/yr',
        min: 70_000,
        max: 90_000,
        currency: 'EUR',
        period: 'year',
      },
    ],
    [
      '$100,000/yr - $150,000/yr',
      {
        raw: '$100,000/yr - $150,000/yr',
        min: 100_000,
        max: 150_000,
        currency: null,
        period: 'year',
      },
    ],
    [
      'US$120,000/yr - US$140,000/yr',
      {
        raw: 'US$120,000/yr - US$140,000/yr',
        min: 120_000,
        max: 140_000,
        currency: 'USD',
        period: 'year',
      },
    ],
    [
      '£50.50/hr - £65.00/hr',
      {
        raw: '£50.50/hr - £65.00/hr',
        min: 50.5,
        max: 65,
        currency: 'GBP',
        period: 'hour',
      },
    ],
    [
      '€5,000/mo - €6,500/mo',
      {
        raw: '€5,000/mo - €6,500/mo',
        min: 5000,
        max: 6500,
        currency: 'EUR',
        period: 'month',
      },
    ],
    [
      '€70K - €90K/yr',
      {
        raw: '€70K - €90K/yr',
        min: 70_000,
        max: 90_000,
        currency: 'EUR',
        period: 'year',
      },
    ],
    [
      'CHF 110,000/yr',
      {
        raw: 'CHF 110,000/yr',
        min: 110_000,
        max: 110_000,
        currency: 'CHF',
        period: 'year',
      },
    ],
    [
      'Up to €85,000/yr',
      {
        raw: 'Up to €85,000/yr',
        min: null,
        max: 85_000,
        currency: 'EUR',
        period: 'year',
      },
    ],
    [
      'From €60,000/yr',
      {
        raw: 'From €60,000/yr',
        min: 60_000,
        max: null,
        currency: 'EUR',
        period: 'year',
      },
    ],
    [
      '€70,000 - 90,000/yr',
      {
        raw: '€70,000 - 90,000/yr',
        min: 70_000,
        max: 90_000,
        currency: 'EUR',
        period: 'year',
      },
    ],
    [
      '€70.5K/yr',
      {
        raw: '€70.5K/yr',
        min: 70_500,
        max: 70_500,
        currency: 'EUR',
        period: 'year',
      },
    ],
    [
      '€70,000/yr - £90,000/yr',
      {
        raw: '€70,000/yr - £90,000/yr',
        min: null,
        max: null,
        currency: null,
        period: null,
      },
    ],
    [
      '$50,000/yr - €60,000/mo',
      {
        raw: '$50,000/yr - €60,000/mo',
        min: null,
        max: null,
        currency: null,
        period: null,
      },
    ],
    [
      '$50,000/yr - €60,000/yr',
      {
        raw: '$50,000/yr - €60,000/yr',
        min: null,
        max: null,
        currency: null,
        period: null,
      },
    ],
    [
      '€50,000/yr - €60,000/mo',
      {
        raw: '€50,000/yr - €60,000/mo',
        min: null,
        max: null,
        currency: null,
        period: null,
      },
    ],
    [
      '€70.000/yr',
      {
        raw: '€70.000/yr',
        min: null,
        max: null,
        currency: null,
        period: null,
      },
    ],
    [
      '€70.000/yr - €90.000/yr',
      {
        raw: '€70.000/yr - €90.000/yr',
        min: null,
        max: null,
        currency: null,
        period: null,
      },
    ],
    [
      '€1.500/mo',
      {
        raw: '€1.500/mo',
        min: null,
        max: null,
        currency: null,
        period: null,
      },
    ],
    [
      '€100,000.00/yr - €150,000.50/yr',
      {
        raw: '€100,000.00/yr - €150,000.50/yr',
        min: 100_000,
        max: 150_000.5,
        currency: 'EUR',
        period: 'year',
      },
    ],
    [
      '$100000/yr',
      {
        raw: '$100000/yr',
        min: 100_000,
        max: 100_000,
        currency: null,
        period: 'year',
      },
    ],
    [
      '$90000/yr - $120000/yr',
      {
        raw: '$90000/yr - $120000/yr',
        min: 90_000,
        max: 120_000,
        currency: null,
        period: 'year',
      },
    ],
    [
      '€100000.50/yr',
      {
        raw: '€100000.50/yr',
        min: 100_000.5,
        max: 100_000.5,
        currency: 'EUR',
        period: 'year',
      },
    ],
    [
      '$4500/mo',
      {
        raw: '$4500/mo',
        min: 4500,
        max: 4500,
        currency: null,
        period: 'month',
      },
    ],
    [
      '$75.25/hr',
      {
        raw: '$75.25/hr',
        min: 75.25,
        max: 75.25,
        currency: null,
        period: 'hour',
      },
    ],
    [
      'Competitive salary',
      {
        raw: 'Competitive salary',
        min: null,
        max: null,
        currency: null,
        period: null,
      },
    ],
    [
      '$100,00/yr',
      {
        raw: '$100,00/yr',
        min: null,
        max: null,
        currency: null,
        period: null,
      },
    ],
    [
      '€70.000,00/yr',
      {
        raw: '€70.000,00/yr',
        min: null,
        max: null,
        currency: null,
        period: null,
      },
    ],
    [
      '$50,000 + $10,000 bonus',
      {
        raw: '$50,000 + $10,000 bonus',
        min: null,
        max: null,
        currency: null,
        period: null,
      },
    ],
    [
      '€90,000/yr - €70,000/yr',
      {
        raw: '€90,000/yr - €70,000/yr',
        min: null,
        max: null,
        currency: null,
        period: null,
      },
    ],
  ])('parses salary %j', (raw, expected) => {
    expect(parseLinkedInSalary(raw)).toEqual(expected);
  });

  it('returns null for blank salary text', () => {
    expect(parseLinkedInSalary('   ')).toBeNull();
    expect(parseLinkedInSalary(undefined)).toBeNull();
  });

  it.each([
    ['Internship', { raw: 'Internship', level: 'entry' }],
    ['Entry level', { raw: 'Entry level', level: 'entry' }],
    ['Associate', { raw: 'Associate', level: 'junior' }],
    ['Mid-Senior level', { raw: 'Mid-Senior level', level: 'senior' }],
    ['Director', { raw: 'Director', level: 'lead' }],
    ['Executive', { raw: 'Executive', level: 'executive' }],
    ['Not Applicable', { raw: 'Not Applicable', level: null }],
    ['Custom Level', { raw: 'Custom Level', level: null }],
  ])('maps seniority %j', (raw, expected) => {
    expect(parseLinkedInSeniority(raw)).toEqual(expected);
  });

  it.each([
    ['Full-time', 'full_time'],
    ['Part-time', 'part_time'],
    ['Contract', 'contract'],
    ['Temporary', 'temporary'],
    ['Internship', 'internship'],
    ['Volunteer', null],
    ['Other', null],
    ['Unknown', null],
  ])('maps employment type %j to %j', (raw, expected) => {
    expect(parseLinkedInEmploymentType(raw)).toBe(expected);
  });

  it('parses day-precision dates and rejects invalid calendar dates', () => {
    expect(parseLinkedInDate('2026-11-17')).toEqual({
      at: new Date('2026-11-17T00:00:00.000Z'),
      precision: 'day',
    });
    expect(parseLinkedInDate('2026-02-31')).toBeNull();
    expect(parseLinkedInDate('2 weeks ago')).toBeNull();
    expect(parseLinkedInDate(undefined)).toBeNull();
  });

  it('parses free-text locations without treating "Remote" as a country', () => {
    expect(parseLinkedInLocation('Chile')).toEqual({
      locationRaw: 'Chile',
      locations: [{ city: null, region: null, country: 'Chile' }],
    });
    expect(parseLinkedInLocation('Remote')).toEqual({
      locationRaw: 'Remote',
      locations: [],
    });
    expect(parseLinkedInLocation('A, B, C, D')).toEqual({
      locationRaw: 'A, B, C, D',
      locations: [{ city: 'A', region: 'B, C', country: 'D' }],
    });
    expect(parseLinkedInLocation('  ')).toEqual({ locationRaw: null, locations: [] });
  });

  it('handles listing card fallbacks (href id, unlinked company, optional card salary) and skips malformed cards', () => {
    const html = `
      <li>
        <div class="job-search-card">
          <a class="base-card__full-link" href="https://us.linkedin.com/jobs/view/engineer-at-solo-2000000001?trk=foo">
            <span class="sr-only">Staff Engineer</span>
          </a>
          <h4 class="base-search-card__subtitle">Solo Labs</h4>
          <span class="job-search-card__salary-info">US$120,000/yr - US$140,000/yr</span>
        </div>
      </li>
      <li>
        <div class="job-search-card">
          <h3 class="base-search-card__title">Missing ID and Company</h3>
        </div>
      </li>
    `;

    const { jobs, cardCount } = parseLinkedInListing(html);
    expect(cardCount).toBe(2);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      externalId: '2000000001',
      url: 'https://www.linkedin.com/jobs/view/2000000001',
      title: 'Staff Engineer',
      company: { name: 'Solo Labs', url: null },
      salary: {
        raw: 'US$120,000/yr - US$140,000/yr',
        min: 120_000,
        max: 140_000,
        currency: 'USD',
        period: 'year',
      },
      published: null,
    });
  });

  it('throws LinkedInDetailParseError when decoratedJobPostingId mismatches requested id or required fields are missing', async () => {
    const html = await readFixture(
      'linkedin',
      '2026-12-03-job-posting-1000000011-with-salary.html',
    );
    expect(() => parseLinkedInDetail(html, '9999999999')).toThrow(LinkedInDetailParseError);
    expect(() => parseLinkedInDetail('<div>empty</div>', '1000000011')).toThrow(
      LinkedInDetailParseError,
    );
  });

  it('detects authwall URLs and authwall HTML documents', () => {
    expect(isLinkedInAuthwallUrl('https://www.linkedin.com/authwall?trk=bf')).toBe(true);
    expect(isLinkedInAuthwallUrl('https://www.linkedin.com/uas/login?session_redirect=...')).toBe(
      true,
    );
    expect(isLinkedInAuthwallUrl('https://www.linkedin.com/checkpoint/challenge/123')).toBe(true);
    expect(
      isLinkedInAuthwallUrl(
        'https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search',
      ),
    ).toBe(false);

    expect(
      isLinkedInAuthwallHtml(
        '<html><head><title>LinkedIn Login, Sign in | LinkedIn</title></head><body><form class="login__form"></form></body></html>',
      ),
    ).toBe(true);
    expect(
      isLinkedInAuthwallHtml(
        '<html><head><meta name="pageKey" content="d_auth_wall_cold"></head><body></body></html>',
      ),
    ).toBe(true);
    expect(isLinkedInAuthwallHtml('<!DOCTYPE html>\n')).toBe(false);
  });
});
