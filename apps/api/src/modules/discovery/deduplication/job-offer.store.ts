import { setTimeout as delay } from 'node:timers/promises';

import { Injectable, Logger } from '@nestjs/common';
import type { JobLocation, NormalizedJob } from '@yajob/shared';

import {
  type JobOffer,
  type JobOfferLocation,
  Prisma,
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

const PEER_SELECT = {
  id: true,
  source: true,
  firstSeenAt: true,
  duplicateOfId: true,
  unpublishedAt: true,
} satisfies Prisma.JobOfferSelect;

const PEER_ORDER_BY: Prisma.JobOfferOrderByWithRelationInput[] = [
  { firstSeenAt: 'asc' },
  { id: 'asc' },
];

/** Maximum transaction attempts when retrying transient concurrency conflicts (P2002 / SQLITE_BUSY). */
const MAX_TRANSACTION_ATTEMPTS = 6;
const RETRY_BASE_DELAY_MS = 10;
const RETRY_MAX_DELAY_MS = 200;
const MAX_CONSECUTIVE_DATABASE_FAILURES = 3;
const REPAIR_CHUNK_SIZE = 500;

function classifyDatabaseFailure(error: unknown): 'retryable' | 'fatal' | 'other' {
  const pending: unknown[] = [error];
  const seen = new Set<object>();
  let transient = false;
  let explicitFatal = false;
  let genericFatal = false;
  let retryable = false;
  while (pending.length > 0 && seen.size < 20) {
    const current = pending.pop();
    if (current === null || typeof current !== 'object' || seen.has(current)) continue;
    seen.add(current);
    const record = current as Record<string, unknown>;
    for (const value of [
      record.code,
      record.originalCode,
      record.message,
      record.originalMessage,
    ]) {
      if (typeof value !== 'string') continue;
      const remaining = value.replace(/\bSQLITE_READONLY_RECOVERY\b/gi, () => {
        transient = true;
        return '';
      });
      // SQLITE_CANTOPEN is intentionally treated as fatal.
      if (/\bSQLITE_(FULL|IOERR|READONLY|CORRUPT|CANTOPEN|NOTADB)\w*/i.test(remaining))
        explicitFatal = true;
      if (/database or disk is full/i.test(value)) explicitFatal = true;
      if (/database is readonly|disk I\/O error|attempt to write a readonly database/i.test(value))
        genericFatal = true;
      if (
        /^(P1008|P2028|P2034)$|SQLITE_(BUSY|LOCKED)|database (?:is locked|table is locked)/i.test(
          value,
        )
      )
        retryable = true;
    }
    if (record.kind === 'SocketTimeout') retryable = true;
    if (typeof record.extendedCode === 'number') {
      const code = record.extendedCode & 255;
      if (record.extendedCode === 264) {
        transient = true;
      } else if ([5, 6].includes(code)) {
        retryable = true;
      } else if ([8, 10, 11, 13, 14, 26].includes(code)) explicitFatal = true;
    }
    pending.push(record.cause, record.meta, record.driverAdapterError);
  }
  if (explicitFatal) return 'fatal';
  if (transient) return 'retryable';
  if (genericFatal) return 'fatal';
  return retryable ? 'retryable' : 'other';
}

const RETRYABLE_PRISMA_CODES = new Set([
  // SQLite busy / lock-upgrade conflict mapped by `@prisma/adapter-better-sqlite3` ("Operation has timed out").
  'P1008',
  // Unique constraint race on concurrent inserts of the same `(source, externalId)`.
  'P2002',
  // Interactive transaction API error (e.g. busy/timeout starting or committing a transaction).
  'P2028',
  // Transaction failed due to a write conflict or deadlock.
  'P2034',
]);

const BUSY_OR_LOCKED_PATTERN =
  /SQLITE_BUSY|SQLITE_LOCKED|database is locked|database table is locked/i;

function isRetryableTransactionError(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (RETRYABLE_PRISMA_CODES.has(error.code)) {
      return true;
    }
  }

  const pending: unknown[] = [error];
  const seen = new Set<object>();
  while (pending.length > 0 && seen.size < 20) {
    const current = pending.pop();
    if (current === null || typeof current !== 'object' || seen.has(current)) continue;
    seen.add(current);
    const record = current as Record<string, unknown>;
    if (
      record.extendedCode === 264 ||
      [record.code, record.originalCode, record.message, record.originalMessage].some(
        (value) => typeof value === 'string' && /\bSQLITE_READONLY_RECOVERY\b/i.test(value),
      )
    )
      return true;
    pending.push(record.cause, record.meta, record.driverAdapterError);
  }

  let current: unknown = error;
  for (let depth = 0; depth < 4 && current !== null && typeof current === 'object'; depth++) {
    const record = current as { code?: unknown; message?: unknown; cause?: unknown };
    if (
      typeof record.code === 'string' &&
      (record.code.startsWith('SQLITE_BUSY') || record.code.startsWith('SQLITE_LOCKED'))
    ) {
      return true;
    }
    if (typeof record.message === 'string' && BUSY_OR_LOCKED_PATTERN.test(record.message)) {
      return true;
    }
    current = record.cause;
  }

  return false;
}

function retryDelayMs(attempt: number): number {
  const exponential = Math.min(RETRY_MAX_DELAY_MS, RETRY_BASE_DELAY_MS * 2 ** (attempt - 1));
  const jitter = Math.floor(Math.random() * RETRY_BASE_DELAY_MS);
  return exponential + jitter;
}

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

/**
 * Persists normalized job offers with within-source deduplication (`(source, externalId)` upsert)
 * and cross-source duplicate linking (`fingerprint` + `duplicateOfId`).
 *
 * Persistence semantics:
 * - **Within-source dedup:** upserts by `(source, externalId)`, keeping `firstSeenAt`, advancing
 *   `lastSeenAt` monotonically, and clearing `unpublishedAt` when a previously unpublished posting
 *   is seen again in a scrape. {@link markUnpublished} records a source's confirmation that a
 *   posting is gone (`fetchDetail()` → `gone`).
 * - **Null-preserving updates:** mirrors `mergeJobDetail()` — populated fields win, while `null`
 *   scalars, `null` composites (`salary`, `published`), and empty lists (`locations`, `tags`)
 *   preserve existing stored values. Non-null composites replace all of their sub-fields together.
 * - **Cross-source dedup:** after every insert, update or publication state change, {@link reconcileGroup} recomputes
 *   `duplicateOfId` across the fingerprint group (and across the old group if a posting's
 *   fingerprint changed). When `computeJobFingerprint()` returns `null` (empty normalized company
 *   or title), the row is stored with `fingerprint: null` and `duplicateOfId: null`.
 * - **Atomicity & concurrency:** each `upsert()` runs inside a Prisma transaction with bounded
 *   retry on unique-constraint races (`P2002`) and SQLite lock/busy contention (`SQLITE_BUSY` /
 *   `SQLITE_LOCKED` / `P2028` / `P2034`).
 *
 * - **Detail level:** `detailFetchedAt` is set to `seenAt` whenever a `full` job is stored and is
 *   kept as is when a `listing` refreshes the row, so a listing never hides that the detail was
 *   already fetched.
 *
 * `JobOfferMatch` persistence and `ScrapeRun` bookkeeping belong to the scrape orchestrator
 * (`ScrapeRunService`).
 */
@Injectable()
export class JobOfferStore {
  private readonly logger = new Logger(JobOfferStore.name);
  /** Serializes transactions within this store instance so concurrent in-process calls never contend on SQLite's single connection. */
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(private readonly prisma: PrismaService) {}

  async upsert(job: NormalizedJob, seenAt: Date = new Date()): Promise<UpsertJobOfferResult> {
    return this.runSerializableTransaction(async (tx) => {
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

  /**
   * Returns the stored posting and its locations, or `null` when the source and id are unknown.
   * The orchestrator uses its detail and publication state to decide whether to fetch.
   */
  async findDetailState(source: string, externalId: string): Promise<StoredJobOffer | null> {
    return this.prisma.jobOffer.findUnique({
      where: { source_externalId: { source, externalId } },
      include: { locations: true },
    });
  }

  /** Stores a newly observed gone posting atomically, without exposing a live row. */
  async insertUnpublished(
    job: NormalizedJob,
    at: Date,
  ): Promise<UpsertJobOfferResult & { changed: boolean }> {
    return this.runSerializableTransaction(async (tx) => {
      const existing = await tx.jobOffer.findUnique({
        where: { source_externalId: { source: job.source, externalId: job.externalId } },
        include: { locations: true },
      });
      if (existing === null) {
        const result = await this.insertOffer(tx, job, at, at);
        return { ...result, changed: true };
      }
      await tx.jobOffer.update({
        where: { id: existing.id },
        data: { unpublishedAt: existing.unpublishedAt ?? at, unpublishedCheckedAt: at },
      });
      if (existing.fingerprint !== null) {
        await this.reconcileGroupInTx(existing.fingerprint, tx);
      }
      const jobOffer = await tx.jobOffer.findUniqueOrThrow({
        where: { id: existing.id },
        include: { locations: true },
      });
      return { status: 'updated', jobOffer, changed: existing.unpublishedAt === null };
    });
  }

  /** Repairs legacy groups with live postings linked to unpublished roots. */
  async repairUnpublishedRoots(
    signal?: AbortSignal,
    chunkSize = REPAIR_CHUNK_SIZE,
  ): Promise<{
    repaired: number;
    failed: number;
    queryFailures: number;
    /** Groups in chunks whose live-group query failed. */
    groupsSkipped: number;
    /** True only if at least one failure occurred and all failures were retryable. */
    retryableOnly: boolean;
    stoppedEarly: boolean;
  }> {
    if (!Number.isSafeInteger(chunkSize) || chunkSize < 1) {
      throw new RangeError('chunkSize must be a positive integer');
    }
    const counts = {
      repaired: 0,
      failed: 0,
      queryFailures: 0,
      groupsSkipped: 0,
      retryableOnly: true,
      stoppedEarly: false,
    };
    const finish = (stoppedEarly: boolean) => ({
      ...counts,
      retryableOnly: counts.retryableOnly && counts.failed + counts.queryFailures > 0,
      stoppedEarly,
    });
    if (signal?.aborted) return finish(true);
    // Counts retryable database failures since the last successful repair.
    let consecutiveDatabaseFailures = 0;
    let lastFingerprint: string | undefined;

    while (!signal?.aborted) {
      let candidates: { fingerprint: string | null }[];
      try {
        const rows = await this.prisma.jobOffer.groupBy({
          by: ['fingerprint'],
          where: {
            fingerprint: lastFingerprint === undefined ? { not: null } : { gt: lastFingerprint },
            duplicateOf: { unpublishedAt: { not: null } },
          },
          orderBy: { fingerprint: 'asc' },
          take: chunkSize,
        });
        candidates = rows;
      } catch (error) {
        counts.queryFailures++;
        const kind = classifyDatabaseFailure(error);
        if (kind === 'retryable') consecutiveDatabaseFailures++;
        else counts.retryableOnly = false;
        this.logger.warn(
          `Could not query duplicate groups for repair: ${error instanceof Error ? error.message : String(error)}`,
        );
        if (signal?.aborted || kind !== 'retryable') return finish(true);
        if (consecutiveDatabaseFailures >= MAX_CONSECUTIVE_DATABASE_FAILURES) {
          this.logger.warn(
            `Stopping duplicate group repair after ${String(consecutiveDatabaseFailures)} retryable database failures since the last successful repair`,
          );
          return finish(true);
        }
        try {
          await delay(retryDelayMs(consecutiveDatabaseFailures), undefined, { signal });
        } catch (error) {
          if (error instanceof Error && error.name === 'AbortError') return finish(true);
          throw error;
        }
        if (signal?.aborted) return finish(true);
        continue;
      }

      const fingerprints = candidates.flatMap(({ fingerprint }) =>
        fingerprint === null ? [] : [fingerprint],
      );
      if (fingerprints.length === 0) break;
      lastFingerprint = fingerprints[fingerprints.length - 1];

      if (signal?.aborted) break;

      let liveGroups: { fingerprint: string | null }[];
      try {
        liveGroups = await this.prisma.jobOffer.findMany({
          where: {
            fingerprint: { in: fingerprints },
            unpublishedAt: null,
          },
          select: { fingerprint: true },
          distinct: ['fingerprint'],
        });
      } catch (error) {
        counts.queryFailures++;
        counts.groupsSkipped += fingerprints.length;
        const kind = classifyDatabaseFailure(error);
        if (kind === 'retryable') {
          consecutiveDatabaseFailures++;
        } else {
          counts.retryableOnly = false;
        }
        this.logger.warn(
          `Could not query live duplicate groups for repair: ${error instanceof Error ? error.message : String(error)}`,
        );
        if (signal?.aborted) break;
        if (kind === 'fatal') return finish(true);
        if (consecutiveDatabaseFailures >= MAX_CONSECUTIVE_DATABASE_FAILURES) {
          this.logger.warn(
            `Stopping duplicate group repair after ${String(consecutiveDatabaseFailures)} retryable database failures since the last successful repair`,
          );
          return finish(true);
        }
        if (candidates.length < chunkSize) break;
        continue;
      }

      for (const { fingerprint } of liveGroups) {
        if (signal?.aborted) break;
        if (fingerprint === null) continue;
        try {
          await this.reconcileGroup(fingerprint);
          counts.repaired++;
          consecutiveDatabaseFailures = 0;
        } catch (error) {
          counts.failed++;
          const kind = classifyDatabaseFailure(error);
          if (kind === 'retryable') {
            consecutiveDatabaseFailures++;
          } else {
            counts.retryableOnly = false;
          }
          this.logger.warn(
            `Could not repair duplicate group ${fingerprint}: ${error instanceof Error ? error.message : String(error)}`,
          );
          if (signal?.aborted) break;
          if (kind === 'fatal') return finish(true);
          if (consecutiveDatabaseFailures >= MAX_CONSECUTIVE_DATABASE_FAILURES) {
            this.logger.warn(
              `Stopping duplicate group repair after ${String(consecutiveDatabaseFailures)} retryable database failures since the last successful repair`,
            );
            return finish(true);
          }
        }
      }

      if (candidates.length < chunkSize) break;
    }

    return finish(signal?.aborted === true);
  }

  /**
   * Records that the source confirmed a stored posting is no longer published (for example a
   * `404` from `fetchDetail()`). Keeps the first `unpublishedAt` when it was already set. Resolves
   * whether a row was changed.
   */
  async markUnpublished(source: string, externalId: string, at: Date): Promise<boolean> {
    return this.runSerializableTransaction(async (tx) => {
      const existing = await tx.jobOffer.findUnique({
        where: { source_externalId: { source, externalId } },
        select: { unpublishedAt: true, fingerprint: true },
      });
      if (existing === null) return false;
      await tx.jobOffer.update({
        where: { source_externalId: { source, externalId } },
        data: { unpublishedAt: existing.unpublishedAt ?? at, unpublishedCheckedAt: at },
      });
      if (existing.fingerprint !== null) {
        await this.reconcileGroupInTx(existing.fingerprint, tx);
      }
      return existing.unpublishedAt === null;
    });
  }

  /**
   * Recomputes `duplicateOfId` for every row sharing `fingerprint`.
   *
   * Group linking rules:
   * - The canonical root is the earliest-seen live row across all sources, ordered by
   *   `(firstSeenAt ASC, id ASC)`. If all rows are unpublished, the earliest row is the root.
   * - The canonical root always has `duplicateOfId = null`.
   * - Every other row from a **different source** than the canonical root points directly to the
   *   canonical root (`duplicateOfId = canonical.id`), so chains never form and a row is never
   *   linked to itself.
   * - Every other row from the **same source** as the canonical root keeps `duplicateOfId = null`
   *   (two postings from the same source are never linked to each other, e.g. reposted slugs on
   *   the same board). Multiple postings from another source each point directly to the canonical
   *   root, so same-source rows never link to one another there either.
   * - To select visible canonical offers, require both `duplicateOfId IS NULL` and
   *   `unpublishedAt IS NULL`: an unpublished same-source row also has a null duplicate link.
   *
   * Exposed publicly so a future hard-delete path (today postings are only soft-unpublished via
   * `unpublishedAt`) can call `reconcileGroup(fingerprint, tx)` after deleting a canonical row
   * (`onDelete: SetNull`) to re-home any surviving rows immediately.
   */
  async reconcileGroup(fingerprint: string, tx?: Prisma.TransactionClient): Promise<void> {
    if (tx !== undefined) {
      await this.reconcileGroupInTx(fingerprint, tx);
      return;
    }
    await this.runSerializableTransaction((innerTx) =>
      this.reconcileGroupInTx(fingerprint, innerTx),
    );
  }

  private runSerializableTransaction<T>(
    operation: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    const run = async (): Promise<T> => {
      let lastError: unknown;
      for (let attempt = 1; attempt <= MAX_TRANSACTION_ATTEMPTS; attempt++) {
        try {
          return await this.prisma.$transaction(operation);
        } catch (error) {
          lastError = error;
          if (attempt === MAX_TRANSACTION_ATTEMPTS || !isRetryableTransactionError(error)) {
            throw error;
          }
          await delay(retryDelayMs(attempt));
        }
      }
      throw lastError;
    };

    const result = this.writeQueue.then(run, run);
    this.writeQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async reconcileGroupInTx(
    fingerprint: string,
    tx: Prisma.TransactionClient,
  ): Promise<void> {
    const members = await tx.jobOffer.findMany({
      where: { fingerprint },
      select: PEER_SELECT,
      orderBy: PEER_ORDER_BY,
    });
    const canonical = members.find((member) => member.unpublishedAt === null) ?? members[0];
    if (canonical === undefined) {
      return;
    }

    if (canonical.duplicateOfId !== null) {
      await tx.jobOffer.update({
        where: { id: canonical.id },
        data: { duplicateOfId: null },
      });
    }

    for (const member of members) {
      if (member.id === canonical.id) continue;
      const targetDuplicateOfId = member.source === canonical.source ? null : canonical.id;
      if (member.duplicateOfId !== targetDuplicateOfId) {
        await tx.jobOffer.update({
          where: { id: member.id },
          data: { duplicateOfId: targetDuplicateOfId },
        });
      }
    }
  }

  private async insertOffer(
    tx: Prisma.TransactionClient,
    job: NormalizedJob,
    seenAt: Date,
    unpublishedAt: Date | null = null,
  ): Promise<UpsertJobOfferResult> {
    const locations = deduplicateLocations(job.locations);
    const fingerprint = computeJobFingerprint({
      title: job.title,
      company: job.company,
      locationRaw: job.locationRaw,
      locations,
      workMode: job.workMode,
    });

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
        duplicateOfId: null,
        firstSeenAt: seenAt,
        lastSeenAt: seenAt,
        unpublishedAt,
        unpublishedCheckedAt: unpublishedAt,
        detailFetchedAt: job.detailLevel === 'full' ? seenAt : null,
        ...(locations.length > 0 ? { locations: { create: locations } } : {}),
      },
      include: { locations: true },
    });

    if (fingerprint === null) {
      return { status: 'inserted', jobOffer: created };
    }

    await this.reconcileGroupInTx(fingerprint, tx);

    const jobOffer = await tx.jobOffer.findUniqueOrThrow({
      where: { id: created.id },
      include: { locations: true },
    });
    return { status: 'inserted', jobOffer };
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
      lastSeenAt,
      // Re-observing a posting in a scrape confirms it is published again.
      unpublishedAt: null,
      unpublishedCheckedAt: null,
    };

    // A listing never downgrades a row already stored at full detail.
    if (job.detailLevel === 'full') {
      updateData.detailFetchedAt =
        existing.detailFetchedAt !== null && existing.detailFetchedAt.getTime() > seenAt.getTime()
          ? existing.detailFetchedAt
          : seenAt;
    }

    // Clear any stale link when the posting drops out of its previous fingerprint group.
    if (fingerprint === null || fingerprint !== existing.fingerprint) {
      updateData.duplicateOfId = null;
    }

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

    await tx.jobOffer.update({
      where: { id: existing.id },
      data: updateData,
    });

    if (fingerprint !== null) {
      await this.reconcileGroupInTx(fingerprint, tx);
    }

    if (existing.fingerprint !== null && existing.fingerprint !== fingerprint) {
      await this.reconcileGroupInTx(existing.fingerprint, tx);
    }

    const jobOffer = await tx.jobOffer.findUniqueOrThrow({
      where: { id: existing.id },
      include: { locations: true },
    });
    return { status: 'updated', jobOffer };
  }
}
