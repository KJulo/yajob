import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  canonicalJobUrlKey,
  CANONICAL_URL_NO_KEY,
  CANONICAL_URL_VERSION,
  trimAsciiWhitespace,
} from '../../../http/index.js';

import {
  Prisma,
  PrismaService,
  DatabaseBusyError,
  isPrismaOrDriverError,
  isDatabaseContention,
  type SalaryPeriod,
  type WorkMode,
} from '../../../database/index.js';
import { SearchProfileNotFoundError } from '../scrape/search-profile.js';
import { JobOfferStore } from '../deduplication/job-offer.store.js';

export class InvalidJobOfferQueryError extends RangeError {
  override readonly name = 'InvalidJobOfferQueryError';
  constructor(
    message: string,
    readonly field?: string,
  ) {
    super(message);
  }
}

export interface JobOfferQueryFilter {
  /** Provider source ids to include. Empty or omitted matches all sources. */
  readonly sources?: readonly string[];
  /** Include only offers first seen at or after this instant (`firstSeenAt >= since`). */
  readonly since?: Date;
  /**
   * Case- and accent-insensitive substring filters matched against title, company or tags.
   * An offer matches when at least one keyword matches.
   */
  readonly keywords?: readonly string[];
  /**
   * Include only offers first found by the latest finished scrape (`succeeded` or `partial`) of
   * each `(source, searchProfileId)` for existing (not deleted) profiles (`searchProfileId != null`),
   * matching exact `offer.source === run.source && offer.firstSeenAt === run.startedAt`. Runs of
   * deleted profiles and sources with no finished runs are ignored; offers inserted by a run that
   * ended `failed` never count as new.
   */
  readonly onlyNew?: boolean;
  /**
   * Include cross-source duplicates (`duplicateOfId != null`) and unpublished postings
   * (`unpublishedAt != null`). Defaults to `false`.
   */
  readonly includeAll?: boolean;
  /** Maximum number of offers to return. Omit to return every matching offer. */
  readonly limit?: number;
  readonly workModes?: readonly WorkMode[];
  readonly profileId?: string;
  readonly cursor?: {
    readonly firstSeenAt: Date;
    readonly id: string;
    readonly total?: number;
    readonly filters?: string;
  };
}

export interface QueriedJobOffer {
  readonly id: string;
  readonly title: string;
  readonly company: string;
  readonly source: string;
  readonly workMode: WorkMode | null;
  readonly locationRaw: string | null;
  readonly seniority: string | null;
  readonly salaryRaw: string | null;
  readonly salaryMin: number | null;
  readonly salaryMax: number | null;
  readonly salaryCurrency: string | null;
  readonly salaryPeriod: SalaryPeriod | null;
  readonly publishedAt: Date | null;
  readonly firstSeenAt: Date;
  readonly lastSeenAt: Date;
  readonly url: string;
  readonly tags: readonly string[];
}

export interface JobOfferSnapshot {
  readonly id: string;
  readonly url: string;
  readonly title: string;
  readonly company: string;
  readonly source: string;
}

export interface JobOfferQueryResult {
  readonly offers: readonly QueriedJobOffer[];
  /** Total matching offers before applying `limit`. */
  readonly total: number;
  readonly nextCursor?: {
    readonly firstSeenAt: Date;
    readonly id: string;
    readonly total?: number;
    readonly filters?: string;
  } | null;
}

const OFFER_SELECT = {
  id: true,
  title: true,
  company: true,
  source: true,
  workMode: true,
  locationRaw: true,
  seniority: true,
  salaryRaw: true,
  salaryMin: true,
  salaryMax: true,
  salaryCurrency: true,
  salaryPeriod: true,
  publishedAt: true,
  firstSeenAt: true,
  lastSeenAt: true,
  url: true,
  tags: true,
} satisfies Prisma.JobOfferSelect;

const KEYWORD_MATCH_SELECT = {
  id: true,
  title: true,
  company: true,
  tags: true,
  firstSeenAt: true,
} satisfies Prisma.JobOfferSelect;

type SelectedJobOfferRow = Prisma.JobOfferGetPayload<{ select: typeof OFFER_SELECT }>;

const OFFER_ORDER_BY: Prisma.JobOfferOrderByWithRelationInput[] = [
  { firstSeenAt: 'desc' },
  { id: 'asc' },
];

const FINISHED_RUN_STATUSES = ['succeeded', 'partial'] as const;
const FETCH_BY_ID_CHUNK_SIZE = 500;
const CANDIDATE_BATCH_SIZE = 5000;

function parseTags(value: Prisma.JsonValue | null): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === 'string');
}

function toQueriedJobOffer(row: SelectedJobOfferRow): QueriedJobOffer {
  return {
    id: row.id,
    title: row.title,
    company: row.company,
    source: row.source,
    workMode: row.workMode,
    locationRaw: row.locationRaw,
    seniority: row.seniority,
    salaryRaw: row.salaryRaw,
    salaryMin: row.salaryMin,
    salaryMax: row.salaryMax,
    salaryCurrency: row.salaryCurrency,
    salaryPeriod: row.salaryPeriod,
    publishedAt: row.publishedAt,
    firstSeenAt: row.firstSeenAt,
    lastSeenAt: row.lastSeenAt,
    url: row.url,
    tags: parseTags(row.tags),
  };
}

function foldText(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

function matchesAnyKeyword(
  title: string,
  company: string,
  tags: readonly string[],
  foldedKeywords: readonly string[],
): boolean {
  const fields = [title, company, ...tags].map(foldText);
  return foldedKeywords.some((keyword) => fields.some((field) => field.includes(keyword)));
}

/**
 * Queries stored `JobOffer` rows for the CLI and future API endpoints.
 *
 * Uses portable Prisma queries only (no raw SQL, no SQLite-specific `LIKE` behavior): keyword
 * filtering scans a minimal projection `(id, title, company, tags)` with case- and accent-folding
 * in memory so SQLite and PostgreSQL behave identically, then hydrates full rows only for the
 * returned page.
 */
@Injectable()
export class JobOfferQueryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly store: JobOfferStore,
  ) {}

  async findById(id: string): Promise<JobOfferSnapshot | null> {
    try {
      return await this.prisma.jobOffer.findUnique({
        where: { id },
        select: { id: true, url: true, title: true, company: true, source: true },
      });
    } catch (error) {
      if (isPrismaOrDriverError(error) && isDatabaseContention(error))
        throw new DatabaseBusyError(error);
      throw error;
    }
  }

  async getDetails(
    id: string,
  ): Promise<(QueriedJobOffer & { description: string | null; companyUrl: string | null }) | null> {
    try {
      const row = await this.prisma.jobOffer.findUnique({
        where: { id },
        select: { ...OFFER_SELECT, description: true, companyUrl: true },
      });
      return row
        ? { ...toQueriedJobOffer(row), description: row.description, companyUrl: row.companyUrl }
        : null;
    } catch (error) {
      if (isPrismaOrDriverError(error) && isDatabaseContention(error))
        throw new DatabaseBusyError(error);
      throw error;
    }
  }

  async findByUrl(url: string): Promise<JobOfferSnapshot | null> {
    return (await this.findAllByUrl(url))[0] ?? null;
  }

  async findAllByUrl(url: string): Promise<JobOfferSnapshot[]> {
    try {
      const trimmed = trimAsciiWhitespace(url);
      const key = canonicalJobUrlKey(trimmed);
      let href = trimmed;
      try {
        href = new URL(trimmed).href;
      } catch {
        /* Exact matching remains available. */
      }
      if (key !== null) {
        await this.store.repairCanonicalUrls();
      }
      const where: Prisma.JobOfferWhereInput =
        key === null ? { url: { in: [trimmed, href] } } : { canonicalUrl: key };
      const rows = await this.prisma.jobOffer.findMany({
        where,
        select: {
          id: true,
          url: true,
          title: true,
          company: true,
          source: true,
          firstSeenAt: true,
        },
      });
      return rows
        .sort(
          (a, b) =>
            a.firstSeenAt.getTime() - b.firstSeenAt.getTime() ||
            (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
        )
        .map(({ id, url: offerUrl, title, company, source }) => ({
          id,
          url: offerUrl,
          title,
          company,
          source,
        }));
    } catch (error) {
      if (isPrismaOrDriverError(error) && isDatabaseContention(error))
        throw new DatabaseBusyError(error);
      throw error;
    }
  }

  /** Batch indexed canonical-URL lookups after repairing any stale offer keys. */
  async findByCanonicalUrls(
    keys: readonly string[],
    signal?: AbortSignal,
  ): Promise<Map<string, JobOfferSnapshot[]>> {
    try {
      const wanted = [...new Set(keys)].filter(
        (key) => key.startsWith(`${CANONICAL_URL_VERSION}:`) && key !== CANONICAL_URL_NO_KEY,
      );
      const result = new Map<string, JobOfferSnapshot[]>();
      if (!wanted.length || signal?.aborted) return result;
      await this.store.repairCanonicalUrls(signal);
      if (signal?.aborted) return result;
      const matches: {
        key: string;
        id: string;
        url: string;
        title: string;
        company: string;
        source: string;
        firstSeenAt: Date;
      }[] = [];
      for (let offset = 0; offset < wanted.length; offset += 200) {
        const chunk = wanted.slice(offset, offset + 200);
        const rows = await this.prisma.jobOffer.findMany({
          where: { canonicalUrl: { in: chunk } },
          select: {
            id: true,
            url: true,
            canonicalUrl: true,
            title: true,
            company: true,
            source: true,
            firstSeenAt: true,
          },
        });
        for (const row of rows) {
          if (row.canonicalUrl !== null) matches.push({ ...row, key: row.canonicalUrl });
        }
      }
      matches.sort(
        (a, b) =>
          a.firstSeenAt.getTime() - b.firstSeenAt.getTime() ||
          (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
      );
      for (const row of matches) {
        const values = result.get(row.key) ?? [];
        values.push({
          id: row.id,
          url: row.url,
          title: row.title,
          company: row.company,
          source: row.source,
        });
        result.set(row.key, values);
      }
      return result;
    } catch (error) {
      if (isPrismaOrDriverError(error) && isDatabaseContention(error))
        throw new DatabaseBusyError(error);
      throw error;
    }
  }

  /** All source IDs present in stored offers, including retired providers. */
  async storedSources(): Promise<string[]> {
    try {
      const rows = await this.prisma.jobOffer.groupBy({ by: ['source'] });
      return rows.map((row) => row.source);
    } catch (error) {
      if (isPrismaOrDriverError(error) && isDatabaseContention(error))
        throw new DatabaseBusyError(error);
      throw error;
    }
  }

  async query(filter: JobOfferQueryFilter = {}): Promise<JobOfferQueryResult> {
    try {
      return await this.queryInternal(filter);
    } catch (error) {
      if (isPrismaOrDriverError(error) && isDatabaseContention(error))
        throw new DatabaseBusyError(error);
      throw error;
    }
  }

  private async queryInternal(filter: JobOfferQueryFilter): Promise<JobOfferQueryResult> {
    if (filter.limit !== undefined && (!Number.isInteger(filter.limit) || filter.limit < 1)) {
      throw new InvalidJobOfferQueryError(
        `Query limit must be a positive integer (got ${String(filter.limit)}).`,
        'limit',
      );
    }

    if (
      filter.cursor !== undefined &&
      (!(filter.cursor.firstSeenAt instanceof Date) ||
        !Number.isFinite(filter.cursor.firstSeenAt.getTime()) ||
        typeof filter.cursor.id !== 'string' ||
        filter.cursor.id.length === 0 ||
        (filter.cursor.total !== undefined &&
          (!Number.isSafeInteger(filter.cursor.total) || filter.cursor.total < 0)) ||
        (filter.cursor.filters !== undefined && !/^[0-9a-f]{16}$/.test(filter.cursor.filters)))
    )
      throw new InvalidJobOfferQueryError('Invalid cursor.', 'cursor');

    const sources =
      filter.sources !== undefined && filter.sources.length > 0
        ? [...new Set(filter.sources)]
        : undefined;
    const conditions: Prisma.JobOfferWhereInput[] = [];

    if (!filter.includeAll) {
      conditions.push({ duplicateOfId: null, unpublishedAt: null });
    }
    if (sources !== undefined) {
      conditions.push({ source: { in: sources } });
    }
    if (filter.since !== undefined) {
      conditions.push({ firstSeenAt: { gte: filter.since } });
    }

    if (filter.workModes?.length) conditions.push({ workMode: { in: [...filter.workModes] } });
    if (filter.profileId !== undefined) {
      if (
        !(await this.prisma.searchProfile.findUnique({
          where: { id: filter.profileId },
          select: { id: true },
        }))
      )
        throw new SearchProfileNotFoundError(filter.profileId);
      conditions.push({ matches: { some: { searchProfileId: filter.profileId } } });
    }

    if (filter.onlyNew) {
      const latestRuns = await this.prisma.scrapeRun.groupBy({
        by: ['source', 'searchProfileId'],
        where: {
          status: { in: [...FINISHED_RUN_STATUSES] },
          searchProfileId: filter.profileId ?? { not: null },
          ...(sources !== undefined ? { source: { in: sources } } : {}),
        },
        _max: { startedAt: true },
      });

      const seenPairs = new Set<string>();
      const newConditions: Prisma.JobOfferWhereInput[] = [];
      for (const run of latestRuns) {
        const startedAt = run._max.startedAt;
        if (startedAt === null) continue;
        const key = `${run.source}\0${startedAt.getTime().toString()}`;
        if (seenPairs.has(key)) continue;
        seenPairs.add(key);
        newConditions.push({
          source: run.source,
          firstSeenAt: startedAt,
        });
      }

      if (newConditions.length === 0) {
        return { offers: [], total: 0 };
      }
      conditions.push({ OR: newConditions });
    }

    const where: Prisma.JobOfferWhereInput = conditions.length > 0 ? { AND: conditions } : {};
    const rawKeywords = filter.keywords ?? [];
    const foldedKeywords = rawKeywords.map(foldText).filter((value) => value !== '');
    if (rawKeywords.length > 0 && foldedKeywords.length === 0) {
      throw new InvalidJobOfferQueryError(
        'Keyword filter contains no searchable characters.',
        'keyword',
      );
    }

    const filters = createHash('sha256')
      .update(
        JSON.stringify({
          sources: [...new Set(sources ?? [])].sort(),
          since: filter.since?.toISOString() ?? null,
          keywords: [...new Set(foldedKeywords)].sort(),
          onlyNew: filter.onlyNew ?? false,
          includeAll: filter.includeAll ?? false,
          workModes: [...new Set(filter.workModes ?? [])].sort(),
          profileId: filter.profileId ?? null,
        }),
      )
      .digest('hex')
      .slice(0, 16);

    if (foldedKeywords.length > 0) {
      // Plain reads, not an interactive transaction: Prisma aborts those after 5 s, which a large
      // table can exceed. Hydration re-applies `where`, so a row changed since the scan (e.g.
      // unpublished) is skipped and the page may come back shorter than requested.
      // Keyword pages keep the first page total for matching filters, except onlyNew, whose
      // latest scrape runs may change. Legacy and mismatched cursors also recount in batches
      // without a snapshot, so count and page can differ if rows change between reads.
      // Hydration may also leave a shorter page.
      const calculateTotal =
        filter.onlyNew === true ||
        filter.cursor?.total === undefined ||
        filter.cursor.filters !== filters;
      let total = calculateTotal ? 0 : filter.cursor.total;
      let scanCursor = calculateTotal ? undefined : filter.cursor;
      let counting = calculateTotal;
      const matches: { id: string; firstSeenAt: Date }[] = [];
      for (;;) {
        const candidates = await this.prisma.jobOffer.findMany({
          where: scanCursor
            ? {
                AND: [
                  where,
                  {
                    OR: [
                      { firstSeenAt: { lt: scanCursor.firstSeenAt } },
                      { firstSeenAt: scanCursor.firstSeenAt, id: { gt: scanCursor.id } },
                    ],
                  },
                ],
              }
            : where,
          select: KEYWORD_MATCH_SELECT,
          orderBy: OFFER_ORDER_BY,
          take: CANDIDATE_BATCH_SIZE,
        });
        for (const candidate of candidates) {
          if (
            matchesAnyKeyword(
              candidate.title,
              candidate.company,
              parseTags(candidate.tags),
              foldedKeywords,
            )
          ) {
            if (counting) total++;
            if (
              (!counting || !filter.cursor) &&
              (filter.limit === undefined || matches.length <= filter.limit)
            )
              matches.push(candidate);
          }
        }
        const lastCandidate = candidates.at(-1);
        if (candidates.length < CANDIDATE_BATCH_SIZE || !lastCandidate) {
          if (counting && filter.cursor) {
            counting = false;
            scanCursor = filter.cursor;
            continue;
          }
          break;
        }
        if (!counting && filter.limit !== undefined && matches.length > filter.limit) break;
        scanCursor = lastCandidate;
      }
      const page = filter.limit !== undefined ? matches.slice(0, filter.limit) : matches;
      const pageIds = page.map((row) => row.id);
      const last = page.at(-1);
      const nextCursor =
        filter.limit !== undefined && matches.length > filter.limit && last
          ? { firstSeenAt: last.firstSeenAt, id: last.id, total, filters }
          : null;
      if (pageIds.length === 0) {
        return { offers: [], total, nextCursor: null };
      }

      const byId = new Map<string, QueriedJobOffer>();
      for (let offset = 0; offset < pageIds.length; offset += FETCH_BY_ID_CHUNK_SIZE) {
        const chunk = pageIds.slice(offset, offset + FETCH_BY_ID_CHUNK_SIZE);
        const rows = await this.prisma.jobOffer.findMany({
          where: { AND: [where, { id: { in: chunk } }] },
          select: OFFER_SELECT,
        });
        for (const row of rows) {
          byId.set(row.id, toQueriedJobOffer(row));
        }
      }

      const offers = pageIds
        .map((id) => byId.get(id))
        .filter((offer): offer is QueriedJobOffer => offer !== undefined);
      return { offers, total, nextCursor };
    }

    if (filter.limit === undefined && filter.cursor === undefined) {
      const rows = await this.prisma.jobOffer.findMany({
        where,
        select: OFFER_SELECT,
        orderBy: OFFER_ORDER_BY,
      });
      const offers = rows.map(toQueriedJobOffer);
      return { offers, total: offers.length };
    }

    // Non-keyword pages continue to recount with SQL on each request.
    const [total, rows] = await this.prisma.$transaction([
      this.prisma.jobOffer.count({ where }),
      this.prisma.jobOffer.findMany({
        where: filter.cursor
          ? {
              AND: [
                where,
                {
                  OR: [
                    { firstSeenAt: { lt: filter.cursor.firstSeenAt } },
                    { firstSeenAt: filter.cursor.firstSeenAt, id: { gt: filter.cursor.id } },
                  ],
                },
              ],
            }
          : where,
        select: OFFER_SELECT,
        orderBy: OFFER_ORDER_BY,
        ...(filter.limit !== undefined ? { take: filter.limit + 1 } : {}),
      }),
    ]);

    const hasMore = filter.limit !== undefined && rows.length > filter.limit;
    const page = filter.limit === undefined ? rows : rows.slice(0, filter.limit);
    const last = page.at(-1);
    return {
      offers: page.map(toQueriedJobOffer),
      total,
      nextCursor: hasMore && last ? { firstSeenAt: last.firstSeenAt, id: last.id } : null,
    };
  }
}
