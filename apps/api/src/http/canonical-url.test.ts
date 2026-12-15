import { describe, expect, it } from 'vitest';
import { canonicalJobUrl } from './canonical-url.js';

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
});
