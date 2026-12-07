import { Injectable } from '@nestjs/common';
import type { JobLocation, NormalizedJob } from '@yajob/shared';

import {
  type JobOffer,
  type JobOfferLocation,
  type Prisma,
  PrismaService,
} from '../../../database/index.js';
import { computeJobFingerprint } from './fingerprint.js';

/** Stored `JobOffer` row with its parsed `JobOfferLocation` rows loaded. */
export type StoredJobOffer = JobOffer & { locations: JobOfferLocation[] };

export interface UpsertJobOfferResult {
  /** Whether `(source, externalId)` was inserted for the first time or refreshed. */
  readonly status: 'inserted' | 'updated';
  /** Persisted job offer row, including its locations and cross-source `duplicateOfId` link. */
  readonly jobOffer: StoredJobOffer;
}

interface FingerprintPeer {
  readonly id: string;
  readonly source: string;
  readonly firstSeenAt: Date;
  readonly duplicateOfId: string | null;
}

const PEER_SELECT = {
  id: true,
  source: true,
  firstSeenAt: true,
  duplicateOfId: true,
} satisfies Prisma.JobOfferSelect;

const PEER_ORDER_BY: Prisma.JobOfferOrderByWithRelationInput[] = [
  { firstSeenAt: 'asc' },
  { id: 'asc' },
];

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/**
 * Extracts HTML for `JobOffer.description`.
 *
 * `docs/job-providers.md` maps `description.html` directly; for a future source that only supplies
 * plain text (`description.html === null`), escaping `description.text` as HTML is the documented
 * stopgap until a dedicated plain-text column exists.
 */
function extractDescription(description: NormalizedJob['description']): string | null {
  if (description === null) {
    return null;
  }
  if (description.html !== null) {
    return description.html;
  }
  return description.text === null ? null : escapeHtml(description.text);
}

function locationRowKey(location: Pick<JobLocation, 'city' | 'region' | 'country'>): string {
  return JSON.stringify([location.city, location.region, location.country]);
}

function deduplicateLocations(locations: readonly JobLocation[]): JobLocation[] {
  const seen = new Set<string>();
  const unique: JobLocation[] = [];
  for (const location of locations) {
    const key = locationRowKey(location);
    if (!seen.has(key)) {
      seen.add(key);
      unique.push({
        city: location.city,
        region: location.region,
        country: location.country,
      });
    }
  }
  return unique;
}

function sameLocationSet(
  existing: readonly JobOfferLocation[],
  incoming: readonly JobLocation[],
): boolean {
  if (existing.length !== incoming.length) {
    return false;
  }
  const incomingKeys = new Set(incoming.map(locationRowKey));
  const existingKeys = new Set(existing.map(locationRowKey));
  if (existingKeys.size !== incomingKeys.size) {
    return false;
  }
  for (const key of existingKeys) {
    if (!incomingKeys.has(key)) {
      return false;
    }
  }
  return true;
}

function comparePeers(a: FingerprintPeer, b: FingerprintPeer): number {
  const timeDiff = a.firstSeenAt.getTime() - b.firstSeenAt.getTime();
  if (timeDiff !== 0) {
    return timeDiff;
  }
  // On exact timestamp ties, keep an already-canonical row ahead of an existing duplicate.
  if (a.duplicateOfId === null && b.duplicateOfId !== null) {
    return -1;
  }
  if (a.duplicateOfId !== null && b.duplicateOfId === null) {
    return 1;
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Walks `duplicateOfId` pointers until reaching the canonical root (`duplicateOfId === null`),
 * guarding against cycles so cross-source links never form chains.
 */
async function resolveCanonicalRoot(
  tx: Prisma.TransactionClient,
  start: FingerprintPeer,
): Promise<FingerprintPeer> {
  let current = start;
  const visited = new Set<string>([current.id]);

  while (current.duplicateOfId !== null) {
    if (visited.has(current.duplicateOfId)) {
      break;
    }
    const parent = await tx.jobOffer.findUnique({
      where: { id: current.duplicateOfId },
      select: PEER_SELECT,
    });
    if (parent === null) {
      break;
    }
    visited.add(parent.id);
    current = parent;
  }

  return current;
}

/**
 * Reconciles `duplicateOfId` across all rows sharing `fingerprint` so every row from a different
 * source than the canonical earliest-seen row points directly to it, and rows from the same source
 * as the canonical row have `duplicateOfId = null`.
 */
async function reconcileFingerprintGroup(
  tx: Prisma.TransactionClient,
  fingerprint: string,
): Promise<void> {
  const peers = await tx.jobOffer.findMany({
    where: { fingerprint },
    select: PEER_SELECT,
    orderBy: PEER_ORDER_BY,
  });
  const canonical = peers[0];
  if (canonical === undefined) {
    return;
  }

  if (canonical.duplicateOfId !== null) {
    await tx.jobOffer.update({
      where: { id: canonical.id },
      data: { duplicateOfId: null },
    });
  }

  for (const peer of peers.slice(1)) {
    const targetDuplicateOfId = peer.source === canonical.source ? null : canonical.id;
    if (peer.duplicateOfId !== targetDuplicateOfId) {
      await tx.jobOffer.update({
        where: { id: peer.id },
        data: { duplicateOfId: targetDuplicateOfId },
      });
    }
  }
}

/**
 * Persists normalized job offers with within-source deduplication (`(source, externalId)` upsert)
 * and cross-source duplicate linking (`fingerprint` + `duplicateOfId`).
 *
 * Persistence semantics:
 * - **Within-source dedup:** upserts by `(source, externalId)`, keeping `firstSeenAt`, advancing
 *   `lastSeenAt` monotonically, and clearing `unpublishedAt` when a previously unpublished posting
 *   is seen again in a scrape. Marking postings as unpublished on `gone` or staleness stays with
 *   the orchestrator (YAJ-16).
 * - **Null-preserving updates:** mirrors `mergeJobDetail()` — populated fields win, while `null`
 *   scalars, `null` composites (`salary`, `published`), and empty lists (`locations`, `tags`)
 *   preserve existing stored values. Non-null composites replace all of their sub-fields together.
 * - **Cross-source dedup:** links a posting via `duplicateOfId` to the canonical (earliest
 *   `firstSeenAt`) row from a **different source** with the same fingerprint. Never links two rows
 *   of the same source and always points directly to the canonical root (never chains).
 * - **Atomicity:** each `upsert()` call runs in a single database transaction.
 *
 * `detailLevel` / `detailFetchedAt`, `JobOfferMatch` persistence and `ScrapeRun` bookkeeping are
 * intentionally left for the scrape orchestrator (YAJ-16).
 */
@Injectable()
export class JobOfferStore {
  constructor(private readonly prisma: PrismaService) {}

  upsert(job: NormalizedJob, seenAt: Date = new Date()): Promise<UpsertJobOfferResult> {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.jobOffer.findUnique({
        where: { source_externalId: { source: job.source, externalId: job.externalId } },
        include: { locations: true },
      });

      if (existing === null) {
        return this.insertOffer(tx, job, seenAt);
      }
      return this.updateOffer(tx, existing, job, seenAt);
    });
  }

  private async insertOffer(
    tx: Prisma.TransactionClient,
    job: NormalizedJob,
    seenAt: Date,
  ): Promise<UpsertJobOfferResult> {
    const locations = deduplicateLocations(job.locations);
    const fingerprint = computeJobFingerprint({
      title: job.title,
      company: job.company,
      locationRaw: job.locationRaw,
      locations,
      workMode: job.workMode,
    });

    const peers = await tx.jobOffer.findMany({
      where: { fingerprint },
      select: PEER_SELECT,
      orderBy: PEER_ORDER_BY,
    });

    const earliestPeer = peers[0];
    let duplicateOfId: string | null = null;
    let becomesNewCanonical = false;

    if (earliestPeer !== undefined) {
      if (earliestPeer.firstSeenAt.getTime() <= seenAt.getTime()) {
        const canonical = await resolveCanonicalRoot(tx, earliestPeer);
        duplicateOfId = canonical.source === job.source ? null : canonical.id;
      } else {
        // Out-of-order insert with an earlier `seenAt`: this row becomes the new canonical root.
        becomesNewCanonical = true;
      }
    }

    const created = await tx.jobOffer.create({
      data: {
        source: job.source,
        externalId: job.externalId,
        url: job.url,
        title: job.title,
        company: job.company.name,
        companyUrl: job.company.url,
        locationRaw: job.locationRaw,
        workMode: job.workMode,
        seniority: job.seniority?.raw ?? null,
        salaryRaw: job.salary?.raw ?? null,
        salaryMin: job.salary?.min ?? null,
        salaryMax: job.salary?.max ?? null,
        salaryCurrency: job.salary?.currency ?? null,
        salaryPeriod: job.salary?.period ?? null,
        description: extractDescription(job.description),
        tags: [...job.tags],
        publishedAt: job.published?.at ?? null,
        publishedAtPrecision: job.published?.precision ?? null,
        fingerprint,
        duplicateOfId,
        firstSeenAt: seenAt,
        lastSeenAt: seenAt,
        unpublishedAt: null,
        ...(locations.length > 0 ? { locations: { create: locations } } : {}),
      },
      include: { locations: true },
    });

    if (becomesNewCanonical) {
      await reconcileFingerprintGroup(tx, fingerprint);
    }

    return { status: 'inserted', jobOffer: created };
  }

  private async updateOffer(
    tx: Prisma.TransactionClient,
    existing: StoredJobOffer,
    job: NormalizedJob,
    seenAt: Date,
  ): Promise<UpsertJobOfferResult> {
    const incomingLocations = deduplicateLocations(job.locations);
    const shouldReplaceLocations =
      incomingLocations.length > 0 && !sameLocationSet(existing.locations, incomingLocations);

    const effectiveLocations: readonly Pick<JobLocation, 'city' | 'region' | 'country'>[] =
      incomingLocations.length > 0 ? incomingLocations : existing.locations;
    const effectiveLocationRaw = job.locationRaw ?? existing.locationRaw;
    const effectiveWorkMode = job.workMode ?? existing.workMode;

    const fingerprint = computeJobFingerprint({
      title: job.title,
      company: job.company,
      locationRaw: effectiveLocationRaw,
      locations: effectiveLocations,
      workMode: effectiveWorkMode,
    });

    const peers = await tx.jobOffer.findMany({
      where: { fingerprint, id: { not: existing.id } },
      select: PEER_SELECT,
      orderBy: PEER_ORDER_BY,
    });

    const selfPeer: FingerprintPeer = {
      id: existing.id,
      source: existing.source,
      firstSeenAt: existing.firstSeenAt,
      duplicateOfId: existing.fingerprint === fingerprint ? existing.duplicateOfId : null,
    };
    const sortedGroup = [...peers, selfPeer].sort(comparePeers);
    const earliest = sortedGroup[0];

    let duplicateOfId: string | null = null;
    let needsGroupReconcile = false;

    if (earliest !== undefined && earliest.id !== existing.id) {
      const canonical = await resolveCanonicalRoot(tx, earliest);
      duplicateOfId =
        canonical.id === existing.id || canonical.source === existing.source ? null : canonical.id;
    } else if (peers.length > 0) {
      // This row is the canonical root for `fingerprint`; ensure peers point to it consistently.
      needsGroupReconcile = true;
    }

    const incomingDescription = extractDescription(job.description);
    const lastSeenAt =
      seenAt.getTime() > existing.lastSeenAt.getTime() ? seenAt : existing.lastSeenAt;

    const updateData: Prisma.JobOfferUncheckedUpdateInput = {
      url: job.url,
      title: job.title,
      company: job.company.name,
      companyUrl: job.company.url ?? existing.companyUrl,
      locationRaw: effectiveLocationRaw,
      workMode: effectiveWorkMode,
      seniority: job.seniority?.raw ?? existing.seniority,
      description: incomingDescription ?? existing.description,
      fingerprint,
      duplicateOfId,
      lastSeenAt,
      // Re-observing a posting in a scrape confirms it is published again.
      unpublishedAt: null,
    };

    if (job.salary !== null) {
      updateData.salaryRaw = job.salary.raw;
      updateData.salaryMin = job.salary.min;
      updateData.salaryMax = job.salary.max;
      updateData.salaryCurrency = job.salary.currency;
      updateData.salaryPeriod = job.salary.period;
    }

    if (job.published !== null) {
      updateData.publishedAt = job.published.at;
      updateData.publishedAtPrecision = job.published.precision;
    }

    if (job.tags.length > 0) {
      updateData.tags = [...job.tags];
    }

    if (shouldReplaceLocations) {
      await tx.jobOfferLocation.deleteMany({ where: { jobOfferId: existing.id } });
      await tx.jobOfferLocation.createMany({
        data: incomingLocations.map((location) => ({
          jobOfferId: existing.id,
          city: location.city,
          region: location.region,
          country: location.country,
        })),
      });
    }

    const updated = await tx.jobOffer.update({
      where: { id: existing.id },
      data: updateData,
      include: { locations: true },
    });

    if (needsGroupReconcile) {
      await reconcileFingerprintGroup(tx, fingerprint);
    }

    if (existing.fingerprint !== null && existing.fingerprint !== fingerprint) {
      await reconcileFingerprintGroup(tx, existing.fingerprint);
    }

    return { status: 'updated', jobOffer: updated };
  }
}
