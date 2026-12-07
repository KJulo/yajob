import { describe, expect, it } from 'vitest';

import { redactUrl } from './redact-url.js';

describe('redactUrl', () => {
  it('keeps allowlisted search and paging query values (case-insensitively)', () => {
    const getonbrd = 'https://www.getonbrd.com/api/v0/search/jobs?query=react&per_page=120&page=2';
    const linkedin =
      'https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search?keywords=Frontend&geoId=104621616&f_TPR=r86400&start=0';

    expect(redactUrl(getonbrd)).toBe(getonbrd);
    expect(redactUrl(linkedin)).toBe(linkedin);
  });

  it.each([
    'api_key',
    'apiKey',
    'token',
    'access_token',
    'client_secret',
    'password',
    'sig',
    'auth',
    'foo',
    'refId',
    'trackingId',
    'custom_param',
  ])('redacts unknown or sensitive parameter %s by default, keeping its key', (name) => {
    expect(redactUrl(`https://example.com/a?q=x&${name}=s3cr3t`)).toBe(
      `https://example.com/a?q=x&${name}=%5BREDACTED%5D`,
    );
  });

  it('redacts repeated values of a non-allowlisted parameter', () => {
    const redacted = redactUrl('https://example.com/a?secret=one&secret=two&q=ts');
    expect(redacted).toBe('https://example.com/a?secret=%5BREDACTED%5D&q=ts');
    expect(redacted).not.toContain('one');
    expect(redacted).not.toContain('two');
  });

  it('removes user info and the fragment', () => {
    expect(redactUrl('https://user:pass@example.com/a#frag')).toBe('https://example.com/a');
  });

  it('does not throw on an invalid URL', () => {
    expect(redactUrl('not a url')).toBe('[REDACTED]');
  });
});
