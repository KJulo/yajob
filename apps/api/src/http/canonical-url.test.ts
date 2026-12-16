import { describe, expect, it } from 'vitest';
import {
  canonicalJobUrl,
  canonicalJobUrlKey,
  canonicalUrlVersionBounds,
  staleJobUrlPrefixes,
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
    expect(canonicalJobUrl('https://co.test/careers?team=x#backend')).toBe(
      'https://co.test/careers?team=x',
    );
    expect(canonicalJobUrl('https://co.test/careers#:~:text=foo')).toBe('https://co.test/careers');
    expect(canonicalJobUrl('https://co.test/#/job/1:~:text=foo')).toBe('https://co.test/#/job/1');
    expect(canonicalJobUrl('https://co.test/careers#backend:~:text=foo')).toBe(
      'https://co.test/careers#backend',
    );
  });
  it('keeps listing anchors with non-identifying query parameters and drops navigation anchors', () => {
    expect(canonicalJobUrl('https://co.test/careers?lang=en#backend')).not.toBe(
      canonicalJobUrl('https://co.test/careers?lang=en#frontend'),
    );
    expect(canonicalJobUrlKey('https://co.test/careers?lang=en#backend')).toBe(
      'v1:https://co.test/careers?lang=en#backend',
    );
    expect(canonicalJobUrl('https://co.test/careers?%4cANG=en&gh_src=x#Backend')).toBe(
      'https://co.test/careers?LANG=en&gh_src=x#Backend',
    );
    expect(canonicalJobUrl('https://co.test/careers?team=x#backend')).toBe(
      'https://co.test/careers?team=x',
    );
    expect(canonicalJobUrl('https://co.test/careers#apply')).toBe('https://co.test/careers');
    expect(canonicalJobUrl('https://co.test/#top')).toBe('https://co.test/');
    expect(canonicalJobUrl('https://co.test/careers#%41PPLY:~:text=x')).toBe(
      'https://co.test/careers',
    );
    expect(canonicalJobUrl('https://co.test/careers#Backend')).toBe(
      'https://co.test/careers#Backend',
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
    expect(canonicalUrlVersionBounds()).toEqual({ lower: 'v1:', upper: 'v1;' });
    expect(canonicalUrlVersionBounds('v10')).toEqual({ lower: 'v10:', upper: 'v10;' });
    const { lower, upper } = canonicalUrlVersionBounds();
    for (const key of ['v1:', 'v1:https://example.test/'])
      expect(key >= lower && key < upper).toBe(true);
    for (const key of ['v0:old', 'v2:new']) expect(key < lower || key >= upper).toBe(true);
  });
  it('normalizes odd forms and versions keys', () => {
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
    expect(canonicalJobUrlKey('https://x.test/a')).toBe('v1:https://x.test/a');
    expect(canonicalJobUrlKey('invalid')).toBeNull();
  });
});

describe('staleJobUrlPrefixes', () => {
  it('cuts paths before escapable characters and adds the default port', () => {
    expect(staleJobUrlPrefixes('https://x.com/jobs/~dev')).toEqual([
      'https://x.com/jobs/',
      'https://x.com:443/jobs/',
    ]);
    expect(staleJobUrlPrefixes('http://x.com:8080/a/b/')).toEqual(['http://x.com:8080/a/b']);
    expect(staleJobUrlPrefixes('garbage')).toEqual([]);
  });
});
