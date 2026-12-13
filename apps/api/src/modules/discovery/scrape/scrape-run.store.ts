import { Injectable } from '@nestjs/common';
import type { KeywordMatchResult } from '@yajob/shared';

import { PrismaService, type ScrapeRunStatus } from '../../../database/index.js';

/** Final counters of a scrape run (`ScrapeRun` columns). */
export interface ScrapeRunMetrics {
  readonly status: ScrapeRunStatus;
  readonly found: number;
  readonly inserted: number;
  readonly updated: number;
  readonly gone: number;
  readonly errors: number;
  readonly errorMessage: string | null;
}

/** Persistence of `ScrapeRun` bookkeeping and `JobOfferMatch` rows for the orchestrator. */
@Injectable()
export class ScrapeRunStore {
  constructor(private readonly prisma: PrismaService) {}

  /** Opens a `running` run of one source (`searchProfileId` is `null` when overrides change what the profile matches). Resolves its id. */
  async start(source: string, searchProfileId: string | null, startedAt: Date): Promise<string> {
    const run = await this.prisma.scrapeRun.create({
      data: { source, searchProfileId, status: 'running', startedAt },
      select: { id: true },
    });
    return run.id;
  }

  /** Closes a run with its status and metrics. */
  async finish(runId: string, metrics: ScrapeRunMetrics, finishedAt: Date): Promise<void> {
    await this.prisma.scrapeRun.update({
      where: { id: runId },
      data: { ...metrics, finishedAt },
    });
  }

  /**
   * Records that `searchProfileId` found `jobOfferId`: creates the match on first sight and
   * refreshes the keyword results and `lastMatchedAt` afterwards, keeping `firstMatchedAt`.
   */
  async upsertMatch(
    jobOfferId: string,
    searchProfileId: string,
    match: Pick<KeywordMatchResult, 'matchedKeywords' | 'relevanceScore'>,
    matchedAt: Date,
  ): Promise<void> {
    const results = {
      matchedKeywords: [...match.matchedKeywords],
      relevanceScore: match.relevanceScore,
      lastMatchedAt: matchedAt,
    };
    await this.prisma.jobOfferMatch.upsert({
      where: { jobOfferId_searchProfileId: { jobOfferId, searchProfileId } },
      create: { jobOfferId, searchProfileId, ...results, firstMatchedAt: matchedAt },
      update: results,
    });
  }
}
