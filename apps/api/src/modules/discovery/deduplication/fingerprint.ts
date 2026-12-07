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
 * company and location.
 *
 * Lives in the backend discovery module rather than `@yajob/shared` because only the API computes
 * and stores fingerprints (keeping `@yajob/shared` runtime-agnostic and free of `node:crypto`).
 */
export function computeJobFingerprint(job: JobFingerprintInput): string {
  const title = normalizeJobTitle(job.title);
  const company = normalizeCompanyName(job.company.name);
  const location = normalizeJobLocation({
    locations: job.locations,
    locationRaw: job.locationRaw,
    workMode: job.workMode,
  });

  // NUL bytes cannot appear in normalized tokens, preventing field-boundary collisions.
  const preimage = `${FINGERPRINT_VERSION}\0${title}\0${company}\0${location}`;
  return createHash('sha256').update(preimage, 'utf8').digest('hex');
}
