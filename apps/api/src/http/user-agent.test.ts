import { describe, expect, it } from 'vitest';

import { HONEST_USER_AGENT } from '../config/http-schemas.js';
import { readApiVersion } from '../config/version.js';
import { defaultUserAgent } from './user-agent.js';

describe('defaultUserAgent', () => {
  it('identifies YaJob honestly, with its version and project URL', () => {
    expect(defaultUserAgent('1.2.3')).toBe('YaJob/1.2.3 (+https://github.com/KJulo/yajob)');
  });

  it("uses the API package's version by default and satisfies the honest UA rule", () => {
    const version = readApiVersion();
    expect(version).toMatch(/^\d+\.\d+\.\d+/);
    const ua = defaultUserAgent();
    expect(ua).toBe(`YaJob/${version} (+https://github.com/KJulo/yajob)`);
    expect(ua).toMatch(HONEST_USER_AGENT);
  });
});
