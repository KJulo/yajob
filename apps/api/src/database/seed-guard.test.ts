import { describe, expect, it } from 'vitest';

import { seedRefusalReason } from './seed-guard.js';

describe('seedRefusalReason', () => {
  it.each(['development', 'test'])('allows seeding with NODE_ENV=%s', (nodeEnv) => {
    expect(seedRefusalReason(nodeEnv, {})).toBeNull();
  });

  it('refuses NODE_ENV=production without the opt-in', () => {
    expect(seedRefusalReason('production', {})).toMatch(/ALLOW_PRODUCTION_SEED=true/);
  });

  it.each(['false', '1', 'yes', ''])('refuses ALLOW_PRODUCTION_SEED=%j', (value) => {
    expect(seedRefusalReason('production', { ALLOW_PRODUCTION_SEED: value })).not.toBeNull();
  });

  it('allows NODE_ENV=production with ALLOW_PRODUCTION_SEED=true', () => {
    expect(seedRefusalReason('production', { ALLOW_PRODUCTION_SEED: 'true' })).toBeNull();
  });
});
