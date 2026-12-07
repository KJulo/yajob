import { describe, expect, it } from 'vitest';

import { defaultUserAgent, readApiVersion } from './user-agent.js';

describe('defaultUserAgent', () => {
  it('identifies YaJob honestly, with its version and project URL', () => {
    expect(defaultUserAgent('1.2.3')).toBe('YaJob/1.2.3 (+https://github.com/KJulo/yajob)');
  });

  it("uses the API package's version by default", () => {
    const version = readApiVersion();
    expect(version).toMatch(/^\d+\.\d+\.\d+/);
    expect(defaultUserAgent()).toBe(`YaJob/${version} (+https://github.com/KJulo/yajob)`);
  });
});
