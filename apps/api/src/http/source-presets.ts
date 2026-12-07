import type { SourcePolicyPreset } from '../config/http-schemas.js';

// Pacing presets for the sources researched in docs/sources. Each provider module registers its
// own at startup (`http.registerSource('getonbrd', GETONBRD_SOURCE_POLICY)`), so adding a source
// never means editing the HTTP client. `HTTP_SOURCE_OVERRIDES` still wins over a preset.

/** GetOnBrd allows 20 requests every 5 seconds per IP (docs/sources/getonbrd.md). */
export const GETONBRD_SOURCE_POLICY = {
  minIntervalMs: 500,
  jitterMs: 0,
  maxConcurrency: 1,
  rateLimitCooldownMs: 10_000,
} as const satisfies SourcePolicyPreset;

/**
 * LinkedIn rate limits aggressively (docs/sources/linkedin.md): sequential requests at least 30 s
 * apart plus 0-10 s of jitter, and on any `429` stop the run and back off for at least 5 minutes.
 */
export const LINKEDIN_SOURCE_POLICY = {
  minIntervalMs: 30_000,
  jitterMs: 10_000,
  maxConcurrency: 1,
  rateLimitCooldownMs: 300_000,
  stopOn429: true,
} as const satisfies SourcePolicyPreset;
