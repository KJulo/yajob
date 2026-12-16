import { Injectable } from '@nestjs/common';
import {
  canonicalJobUrl,
  canonicalJobUrlKey,
  CANONICAL_URL_NO_KEY,
  CANONICAL_URL_VERSION,
  staleCanonicalUrlConditions,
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
} satisfies Prisma.JobOfferSelect;

type SelectedJobOfferRow = Prisma.JobOfferGetPayload<{ select: typeof OFFER_SELECT }>;

const OFFER_ORDER_BY: Prisma.JobOfferOrderByWithRelationInput[] = [
  { firstSeenAt: 'desc' },
  { id: 'asc' },
];

const FINISHED_RUN_STATUSES = ['succeeded', 'partial'] as const;
const FETCH_BY_ID_CHUNK_SIZE = 500;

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
  constructor(private readonly prisma: PrismaService) {}

  async findById(id: string): Promise<JobOfferSnapshot | null> {
    return this.prisma.jobOffer.findUnique({
      where: { id },
      select: { id: true, url: true, title: true, company: true, source: true },
    });
  }

  async findByUrl(url: string): Promise<JobOfferSnapshot | null> {
    return (await this.findAllByUrl(url))[0] ?? null;
  }

  async findAllByUrl(url: string): Promise<JobOfferSnapshot[]> {
    const trimmed = trimAsciiWhitespace(url);
    const canonical = canonicalJobUrl(trimmed);
    const key = canonicalJobUrlKey(trimmed);
    let href = trimmed;
    const prefixes: string[] = [];
    try {
      const parsed = new URL(trimmed);
      href = parsed.href;
      if (canonical !== null) {
        const rawPath =
          parsed.pathname.length > 1 && parsed.pathname.endsWith('/')
            ? parsed.pathname.slice(0, -1)
            : parsed.pathname;
        const paths = new Set([rawPath, new URL(canonical).pathname]);
        const defaultPort = parsed.protocol === 'https:' ? '443' : '80';
        for (const path of paths) {
          prefixes.push(`${parsed.origin}${path}`);
          if (!parsed.port) prefixes.push(`${parsed.origin}:${defaultPort}${path}`);
        }
      }
    } catch {
      /* Exact matching remains available. */
    }
    const stale =
      key === null
        ? null
        : await this.prisma.jobOffer.findFirst({
            where: {
              OR: staleCanonicalUrlConditions(),
            },
            select: { id: true },
          });
    const select = {
      id: true,
      url: true,
      canonicalUrl: true,
      title: true,
      company: true,
      source: true,
      firstSeenAt: true,
    } satisfies Prisma.JobOfferSelect;
    const where: Prisma.JobOfferWhereInput =
      key !== null && stale === null
        ? { canonicalUrl: key }
        : {
            OR: [
              { url: { in: [trimmed, href] } },
              ...(key === null ? [] : [{ canonicalUrl: key }]),
              ...(stale === null || prefixes.length === 0
                ? []
                : [
                    {
                      AND: [
                        {
                          OR: staleCanonicalUrlConditions(),
                        },
                        { OR: prefixes.map((prefix) => ({ url: { startsWith: prefix } })) },
                      ],
                    },
                  ]),
            ],
          };
    const rows = await this.prisma.jobOffer.findMany({ where, select });
    const sorted = rows
      .filter(
        (row) =>
          row.url === trimmed ||
          row.url === href ||
          (key !== null && (row.canonicalUrl === key || canonicalJobUrlKey(row.url) === key)),
      )
      .sort(
        (a, b) =>
          a.firstSeenAt.getTime() - b.firstSeenAt.getTime() ||
          (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
      );
    const seen = new Set<string>();
    return sorted
      .filter((row) => {
        if (seen.has(row.id)) return false;
        seen.add(row.id);
        return true;
      })
      .map(({ id, url: offerUrl, title, company, source }) => ({
        id,
        url: offerUrl,
        title,
        company,
        source,
      }));
  }

  /** Batch indexed keys; use the same stale URL-prefix fallback as findAllByUrl. */
  async findByCanonicalUrls(keys: readonly string[]): Promise<Map<string, JobOfferSnapshot[]>> {
    try {
      const wanted = [...new Set(keys)].filter(
        (key) => key.startsWith(`${CANONICAL_URL_VERSION}:`) && key !== CANONICAL_URL_NO_KEY,
      );
      const wantedSet = new Set(wanted);
      const result = new Map<string, JobOfferSnapshot[]>();
      if (!wanted.length) return result;
      const stale = await this.prisma.jobOffer.findFirst({
        where: {
          OR: [
            { canonicalUrl: null },
            { NOT: { canonicalUrl: { startsWith: `${CANONICAL_URL_VERSION}:` } } },
          ],
        },
        select: { id: true },
      });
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
        const prefixes = stale
          ? chunk.flatMap((key) => {
              try {
                const url = new URL(key.slice(CANONICAL_URL_VERSION.length + 1));
                const path =
                  url.pathname.length > 1 && url.pathname.endsWith('/')
                    ? url.pathname.slice(0, -1)
                    : url.pathname;
                return [
                  `${url.origin}${path}`,
                  `${url.origin}:${url.protocol === 'https:' ? '443' : '80'}${path}`,
                ];
              } catch {
                return [];
              }
            })
          : [];
        const rows = await this.prisma.jobOffer.findMany({
          where:
            stale && prefixes.length
              ? {
                  OR: [
                    { canonicalUrl: { in: chunk } },
                    {
                      AND: [
                        {
                          OR: [
                            { canonicalUrl: null },
                            { NOT: { canonicalUrl: { startsWith: `${CANONICAL_URL_VERSION}:` } } },
                          ],
                        },
                        { OR: prefixes.map((prefix) => ({ url: { startsWith: prefix } })) },
                      ],
                    },
                  ],
                }
              : { canonicalUrl: { in: chunk } },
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
          const key = row.canonicalUrl?.startsWith(`${CANONICAL_URL_VERSION}:`)
            ? row.canonicalUrl
            : canonicalJobUrlKey(row.url);
          if (key && wantedSet.has(key) && chunk.includes(key)) matches.push({ ...row, key });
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
        by: ['source', 'searchProfileId'],
        where: {
          status: { in: [...FINISHED_RUN_STATUSES] },
          searchProfileId: { not: null },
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
      throw new RangeError('Keyword filter contains no searchable characters.');
    }

    if (foldedKeywords.length > 0) {
      // Plain reads, not an interactive transaction: Prisma aborts those after 5 s, which a large
      // table can exceed. Hydration re-applies `where`, so a row changed since the scan (e.g.
      // unpublished) is skipped and the page may come back shorter than requested.
      const candidates = await this.prisma.jobOffer.findMany({
        where,
        select: KEYWORD_MATCH_SELECT,
        orderBy: OFFER_ORDER_BY,
      });
      const matchedIds = candidates
        .filter((candidate) =>
          matchesAnyKeyword(
            candidate.title,
            candidate.company,
            parseTags(candidate.tags),
            foldedKeywords,
          ),
        )
        .map((candidate) => candidate.id);
      const total = matchedIds.length;
      const pageIds = filter.limit !== undefined ? matchedIds.slice(0, filter.limit) : matchedIds;
      if (pageIds.length === 0) {
        return { offers: [], total: 0 };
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
      return { offers, total };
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

    const [total, rows] = await this.prisma.$transaction([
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
