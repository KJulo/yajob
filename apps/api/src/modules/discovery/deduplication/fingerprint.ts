import { createHash } from 'node:crypto';

import type { JobLocation, WorkMode } from '@yajob/shared';

import { normalizeCompanyName, normalizeJobLocation, normalizeJobTitle } from './normalize.js';

/** Version prefix embedded in the hash preimage so normalization upgrades stay explicit. */
export const FINGERPRINT_VERSION = 'v1';

/**
 * Minimum fields needed to compute a cross-source dedup fingerprint. Every `NormalizedJob`
 * satisfies this shape structurally.
 */
export interface JobFingerprintInput {
  readonly title: string;
  readonly company: { readonly name: string };
  readonly locationRaw: string | null;
  readonly locations: readonly JobLocation[];
  readonly workMode: WorkMode | null;
}

/**
 * Computes a deterministic SHA-256 cross-source deduplication fingerprint from normalized title,
 * company and location, or `null` when cross-source fingerprinting is not safe.
 *
 * Rules:
 * - Returns `null` when either the normalized company name or normalized title is empty (for
 *   example punctuation-only placeholders), preventing unrelated postings from colliding on an
 *   empty key.
 * - A missing location (`''`) still produces a fingerprint when both title and company are
 *   non-empty. Because the NUL-delimited preimage distinguishes `''` (unknown location),
 *   `'remote'` (location-less remote), and `'city country'` (located), a locationless posting
 *   only matches another locationless posting with the same normalized title and company, never
 *   a located or explicitly remote posting.
 *
 * Lives in the backend discovery module rather than `@yajob/shared` because only the API computes
 * and stores fingerprints (keeping `@yajob/shared` runtime-agnostic and free of `node:crypto`).
 */
export function computeJobFingerprint(job: JobFingerprintInput): string | null {
  const title = normalizeJobTitle(job.title);
  const company = normalizeCompanyName(job.company.name);
  if (title === '' || company === '') {
    return null;
  }

  const location = normalizeJobLocation({
    locations: job.locations,
    locationRaw: job.locationRaw,
    workMode: job.workMode,
  });

  // NUL bytes cannot appear in normalized tokens, preventing field-boundary collisions.
  const preimage = `${FINGERPRINT_VERSION}\0${title}\0${company}\0${location}`;
  return createHash('sha256').update(preimage, 'utf8').digest('hex');
}
