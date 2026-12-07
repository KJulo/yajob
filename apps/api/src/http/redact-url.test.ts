import { describe, expect, it } from 'vitest';

import { redactUrl } from './redact-url.js';

describe('redactUrl', () => {
  it('keeps ordinary query values', () => {
    const url = 'https://www.getonbrd.com/api/v0/search/jobs?query=react&per_page=120&page=2';
    expect(redactUrl(url)).toBe(url);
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
  ])('redacts the value of %s', (name) => {
    expect(redactUrl(`https://example.com/a?q=x&${name}=s3cr3t`)).toBe(
      `https://example.com/a?q=x&${name}=%5BREDACTED%5D`,
    );
  });

  it('removes user info and the fragment', () => {
    expect(redactUrl('https://user:pass@example.com/a#frag')).toBe('https://example.com/a');
  });

  it('does not throw on an invalid URL', () => {
    expect(redactUrl('not a url')).toBe('[REDACTED]');
  });
});
