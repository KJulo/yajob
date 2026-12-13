import { Injectable } from '@nestjs/common';

import {
  Prisma,
  PrismaService,
  type SalaryPeriod,
  type WorkMode,
} from '../../../database/index.js';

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
   * Include only offers first seen in the most recent `ScrapeRun` of their source
   * (`firstSeenAt >= max(ScrapeRun.startedAt)` per source; sources with no runs match nothing).
   */
  readonly onlyNew?: boolean;
  /**
   * Include cross-source duplicates (`duplicateOfId != null`) and unpublished postings
   * (`unpublishedAt != null`). Defaults to `false`.
   */
  readonly includeAll?: boolean;
  /** Maximum number of offers to return. Omit to return every matching offer. */
  readonly limit?: number;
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

export interface JobOfferQueryResult {
  readonly offers: readonly QueriedJobOffer[];
  /** Total matching offers before applying `limit`. */
  readonly total: number;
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

type SelectedJobOfferRow = Prisma.JobOfferGetPayload<{ select: typeof OFFER_SELECT }>;

const OFFER_ORDER_BY: Prisma.JobOfferOrderByWithRelationInput[] = [
  { firstSeenAt: 'desc' },
  { id: 'asc' },
];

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

function matchesAnyKeyword(offer: QueriedJobOffer, foldedKeywords: readonly string[]): boolean {
  const fields = [offer.title, offer.company, ...offer.tags].map(foldText);
  return foldedKeywords.some((keyword) => fields.some((field) => field.includes(keyword)));
}

/**
 * Queries stored `JobOffer` rows for the CLI and future API endpoints.
 *
 * Uses portable Prisma queries only (no raw SQL, no SQLite-specific `LIKE` behavior): keyword
 * filtering is performed in memory with case- and accent-folding so SQLite and PostgreSQL behave
 * identically.
 */
@Injectable()
export class JobOfferQueryService {
  constructor(private readonly prisma: PrismaService) {}

  async query(filter: JobOfferQueryFilter = {}): Promise<JobOfferQueryResult> {
    if (filter.limit !== undefined && (!Number.isInteger(filter.limit) || filter.limit < 1)) {
      throw new RangeError(`Query limit must be a positive integer (got ${String(filter.limit)}).`);
    }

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

    if (filter.onlyNew) {
      const latestRuns = await this.prisma.scrapeRun.groupBy({
        by: ['source'],
        _max: { startedAt: true },
        ...(sources !== undefined ? { where: { source: { in: sources } } } : {}),
      });
      const newConditions: Prisma.JobOfferWhereInput[] = [];
      for (const run of latestRuns) {
        if (run._max.startedAt !== null) {
          newConditions.push({
            source: run.source,
            firstSeenAt: { gte: run._max.startedAt },
          });
        }
      }
      if (newConditions.length === 0) {
        return { offers: [], total: 0 };
      }
      conditions.push({ OR: newConditions });
    }

    const where: Prisma.JobOfferWhereInput = conditions.length > 0 ? { AND: conditions } : {};
    const foldedKeywords = (filter.keywords ?? []).map(foldText).filter((value) => value !== '');

    if (foldedKeywords.length > 0) {
      const rows = await this.prisma.jobOffer.findMany({
        where,
        select: OFFER_SELECT,
        orderBy: OFFER_ORDER_BY,
      });
      const matched = rows
        .map(toQueriedJobOffer)
        .filter((offer) => matchesAnyKeyword(offer, foldedKeywords));
      const offers = filter.limit !== undefined ? matched.slice(0, filter.limit) : matched;
      return { offers, total: matched.length };
    }

    if (filter.limit === undefined) {
      const rows = await this.prisma.jobOffer.findMany({
        where,
        select: OFFER_SELECT,
        orderBy: OFFER_ORDER_BY,
      });
      const offers = rows.map(toQueriedJobOffer);
      return { offers, total: offers.length };
    }

    const [total, rows] = await Promise.all([
      this.prisma.jobOffer.count({ where }),
      this.prisma.jobOffer.findMany({
        where,
        select: OFFER_SELECT,
        orderBy: OFFER_ORDER_BY,
        take: filter.limit,
      }),
    ]);

    return { offers: rows.map(toQueriedJobOffer), total };
  }
}
