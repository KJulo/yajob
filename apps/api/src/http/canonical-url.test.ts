import { describe, expect, it } from 'vitest';
import {
  CANONICAL_URL_NO_KEY,
  CANONICAL_URL_VERSION,
  canonicalJobUrl,
  canonicalJobUrlKey,
  canonicalUrlVersionBounds,
} from './canonical-url.js';

describe('canonicalJobUrl', () => {
  it('removes fragments and tracking segments while preserving other parameters', () => {
    expect(
      canonicalJobUrl(
        ' https://EXAMPLE.com/job/?a=1&utm_source=x&UTM_Medium=y&%75tm_x=z&utmost=1&b=2#part\n',
      ),
    ).toBe('https://example.com/job?a=1&utmost=1&b=2');
    expect(canonicalJobUrl('https://x.test/path/?utm_source=x')).toBe('https://x.test/path');
    expect(canonicalJobUrl('https://x.test')).toBe(canonicalJobUrl('https://x.test/'));
    expect(canonicalJobUrl('https://x.test/a//')).toBe('https://x.test/a/');
  });
  it('rejects invalid and non-http URLs', () => {
    expect(canonicalJobUrl('garbage')).toBeNull();
    expect(canonicalJobUrl('ftp://example.com')).toBeNull();
  });
  it('preserves route fragments but drops plain anchors', () => {
    expect(canonicalJobUrl('https://board.test/#/job/1')).not.toBe(
      canonicalJobUrl('https://board.test/#/job/2'),
    );
    expect(canonicalJobUrl('https://board.test/#!/job/1')).toBe('https://board.test/#!/job/1');
    expect(canonicalJobUrl('https://x.test/a#apply')).toBe(canonicalJobUrl('https://x.test/a'));
    expect(canonicalJobUrl('https://co.test/jobs/123#perks')).toBe('https://co.test/jobs/123');
    expect(canonicalJobUrl('https://co.test/jobs/123#backend')).toBe('https://co.test/jobs/123');
  });
});

describe('listing anchors and URL normalization', () => {
  it('keeps identifying anchors only on listing pages', () => {
    expect(canonicalJobUrl('https://co.test/careers#backend')).not.toBe(
      canonicalJobUrl('https://co.test/careers#frontend'),
    );
    expect(canonicalJobUrl('https://co.test/careers/#backend')).toBe(
      canonicalJobUrl('https://co.test/careers#backend'),
    );
    expect(canonicalJobUrl('https://co.test/#backend')).toBe('https://co.test/#backend');
    expect(canonicalJobUrl('https://co.test/jobs/view/123#apply')).toBe(
      canonicalJobUrl('https://co.test/jobs/view/123'),
    );
    expect(canonicalJobUrl('https://co.test/careers?gh_jid=123#backend')).toBe(
      'https://co.test/careers?gh_jid=123',
    );
    expect(canonicalJobUrl('https://co.test/careers#:~:text=foo')).toBe('https://co.test/careers');
    expect(canonicalJobUrl('https://co.test/#/job/1:~:text=foo')).toBe('https://co.test/#/job/1');
    expect(canonicalJobUrl('https://co.test/careers#backend:~:text=foo')).toBe(
      'https://co.test/careers#backend',
    );
  });
  it('keeps listing anchors with ignored and filter query parameters', () => {
    expect(canonicalJobUrl('https://co.test/careers?lang=en#backend')).not.toBe(
      canonicalJobUrl('https://co.test/careers?lang=en#frontend'),
    );
    expect(canonicalJobUrlKey('https://co.test/careers?lang=en#backend')).toBe(
      `${CANONICAL_URL_VERSION}:https://co.test/careers?lang=en#backend`,
    );
    expect(canonicalJobUrl('https://co.test/careers?%4cANG=en&ref=home#Backend')).toBe(
      'https://co.test/careers?LANG=en&ref=home#Backend',
    );
    expect(canonicalJobUrl('https://co.test/careers?department=eng#backend')).not.toBe(
      canonicalJobUrl('https://co.test/careers?department=eng#frontend'),
    );
    expect(canonicalJobUrl('https://co.test/careers?departments[]=12#backend')).not.toBe(
      canonicalJobUrl('https://co.test/careers?departments[]=12#frontend'),
    );
    expect(canonicalJobUrl('https://co.test/careers?departments%5B%5D=12#backend')).not.toBe(
      canonicalJobUrl('https://co.test/careers?departments%5B%5D=12#frontend'),
    );
    expect(canonicalJobUrl('https://co.test/careers?team=x&location=y#backend')).not.toBe(
      canonicalJobUrl('https://co.test/careers?team=x&location=y#frontend'),
    );
    // Only one trailing "[]" is stripped for filter matching.
    expect(canonicalJobUrl('https://co.test/careers?departments[][]=12#backend')).toBe(
      'https://co.test/careers?departments[][]=12',
    );
  });
  it('strips tracking query parameters everywhere and keeps listing anchors when only tracking params were present', () => {
    expect(canonicalJobUrl('https://co.test/careers?fbclid=1#backend')).toBe(
      canonicalJobUrl('https://co.test/careers#backend'),
    );
    expect(canonicalJobUrl('https://co.test/jobs/123?gclid=x')).toBe(
      canonicalJobUrl('https://co.test/jobs/123'),
    );
    expect(canonicalJobUrl('https://co.test/jobs/123?utm_source=a&fbclid=b')).toBe(
      canonicalJobUrl('https://co.test/jobs/123'),
    );
    expect(canonicalJobUrl('https://co.test/careers?gh_src=abc#backend')).toBe(
      canonicalJobUrl('https://co.test/careers#backend'),
    );
    expect(canonicalJobUrl('https://co.test/careers?%4cANG=en&gh_src=x#Backend')).toBe(
      'https://co.test/careers?LANG=en#Backend',
    );
    expect(
      canonicalJobUrl('https://co.test/jobs/123?%46B%43LID=1&lever-source=web&trackingId=9'),
    ).toBe('https://co.test/jobs/123');
  });
  it('drops listing anchors when identifying or unknown query parameters remain', () => {
    expect(canonicalJobUrl('https://co.test/careers?gh_jid=123#backend')).toBe(
      canonicalJobUrl('https://co.test/careers?gh_jid=123#frontend'),
    );
    expect(canonicalJobUrl('https://co.test/careers?foo=1#a')).toBe(
      canonicalJobUrl('https://co.test/careers?foo=1#b'),
    );
    expect(canonicalJobUrl('https://co.test/careers?department=eng&gh_jid=123#backend')).toBe(
      canonicalJobUrl('https://co.test/careers?department=eng&gh_jid=123#frontend'),
    );
  });
  it('drops navigation and section anchors while preserving job anchors on listing pages', () => {
    expect(canonicalJobUrl('https://co.test/careers#apply')).toBe('https://co.test/careers');
    expect(canonicalJobUrl('https://co.test/#top')).toBe('https://co.test/');
    expect(canonicalJobUrl('https://co.test/careers#%41PPLY:~:text=x')).toBe(
      'https://co.test/careers',
    );
    expect(canonicalJobUrl('https://co.test/careers#Backend')).toBe(
      'https://co.test/careers#Backend',
    );
    expect(canonicalJobUrl('https://co.test/careers#perks')).toBe(
      canonicalJobUrl('https://co.test/careers'),
    );
    expect(canonicalJobUrl('https://co.test/careers#why-join-us')).toBe(
      canonicalJobUrl('https://co.test/careers'),
    );
    expect(canonicalJobUrl('https://co.test/careers#senior-backend-engineer')).not.toBe(
      canonicalJobUrl('https://co.test/careers#frontend-engineer'),
    );
  });
  it('normalizes fragment escapes and drops additional navigation anchors', () => {
    expect(canonicalJobUrl('https://co.test/#/job/%31')).toBe(
      canonicalJobUrl('https://co.test/#/job/1'),
    );
    expect(canonicalJobUrl('https://co.test/careers#back%2Dend')).toBe(
      canonicalJobUrl('https://co.test/careers#back-end'),
    );
    expect(canonicalJobUrl('https://acme.com/#about')).toBe('https://acme.com/');
    expect(canonicalJobUrl('https://acme.com/careers#team')).toBe('https://acme.com/careers');
  });
  it('recognizes more listing navigation anchors', () => {
    expect(canonicalJobUrl('https://acme.com/careers#open-positions')).toBe(
      'https://acme.com/careers',
    );
    expect(canonicalJobUrl('https://acme.com/#jobs')).toBe('https://acme.com/');
  });
  it('derives version bounds containing the empty marker and all current keys', () => {
    expect(canonicalUrlVersionBounds()).toEqual({
      lower: `${CANONICAL_URL_VERSION}:`,
      upper: `${CANONICAL_URL_VERSION};`,
    });
    expect(canonicalUrlVersionBounds('v10')).toEqual({ lower: 'v10:', upper: 'v10;' });
    const { lower, upper } = canonicalUrlVersionBounds();
    for (const key of [CANONICAL_URL_NO_KEY, `${CANONICAL_URL_VERSION}:https://example.test/`])
      expect(key >= lower && key < upper).toBe(true);
    // Deliberately older (v1) and newer (v9) version keys fall outside current bounds.
    for (const key of ['v1:old', 'v9:new']) expect(key < lower || key >= upper).toBe(true);
  });
  it('normalizes odd forms and versions keys with v2 prefix', () => {
    expect(canonicalJobUrl('https://x.test:443/a')).toBe(canonicalJobUrl('https://x.test/a'));
    expect(canonicalJobUrl('https://user:pw@x.test/a')).toBe(canonicalJobUrl('https://x.test/a'));
    expect(canonicalJobUrl('https://bücher.de/jobs')).toBe(
      canonicalJobUrl('https://xn--bcher-kva.de/jobs'),
    );
    expect(canonicalJobUrl('https://x.test/dise%c3%b1ador')).toBe(
      canonicalJobUrl('https://x.test/diseñador'),
    );
    expect(canonicalJobUrl('https://x.test/dise%C3%B1ador')).toBe(
      canonicalJobUrl('https://x.test/diseñador'),
    );
    expect(canonicalJobUrl(' \thttps://x.test/%41%7e%2f?q=%41%2f\n')).toBe(
      'https://x.test/A~%2F?q=A%2F',
    );
    expect(CANONICAL_URL_VERSION).toBe('v2');
    expect(canonicalJobUrlKey('https://x.test/a')).toBe('v2:https://x.test/a');
    expect(canonicalJobUrlKey('invalid')).toBeNull();
  });
});
