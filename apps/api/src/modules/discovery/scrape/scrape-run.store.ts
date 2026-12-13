import { Injectable, Logger } from '@nestjs/common';
import type { KeywordMatchResult } from '@yajob/shared';
import { hostname } from 'node:os';

import { PrismaService, type ScrapeRunStatus } from '../../../database/index.js';

const STALE_RUN_AGE_MS = 12 * 60 * 60 * 1000;
const DEAD_OWNER_MESSAGE = 'Scrape owner process no longer exists';
const EXPIRED_RUN_MESSAGE = 'Scrape run exceeded the 12-hour recovery limit';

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
  private readonly logger = new Logger(ScrapeRunStore.name);
  constructor(private readonly prisma: PrismaService) {}

  /** Opens a `running` run of one source (`searchProfileId` is `null` when overrides change what the profile matches). Resolves its id. */
  async start(source: string, searchProfileId: string | null, startedAt: Date): Promise<string> {
    const run = await this.prisma.scrapeRun.create({
      data: {
        source,
        searchProfileId,
        status: 'running',
        startedAt,
        ownerPid: process.pid,
        ownerHostname: hostname(),
      },
      select: { id: true },
    });
    return run.id;
  }

  /** Closes a run with its status and metrics. */
  async finish(runId: string, metrics: ScrapeRunMetrics, finishedAt: Date): Promise<void> {
    const result = await this.prisma.scrapeRun.updateMany({
      where: {
        id: runId,
        OR: [
          { status: 'running' },
          { status: 'failed', errorMessage: { in: [DEAD_OWNER_MESSAGE, EXPIRED_RUN_MESSAGE] } },
        ],
      },
      data: { ...metrics, finishedAt },
    });
    if (result.count === 0)
      this.logger.warn(`Could not finish scrape run ${runId}: no eligible row`);
  }

  async failInterrupted(): Promise<void> {
    await this.prisma.scrapeRun.updateMany({
      where: { ownerPid: process.pid, ownerHostname: hostname(), status: 'running' },
      data: { status: 'failed', finishedAt: new Date(), errorMessage: 'Interrupted (forced exit)' },
    });
  }

  async recoverStale(): Promise<void> {
    await this.prisma.scrapeRun.updateMany({
      where: { status: 'running', startedAt: { lt: new Date(Date.now() - STALE_RUN_AGE_MS) } },
      data: { status: 'failed', finishedAt: new Date(), errorMessage: EXPIRED_RUN_MESSAGE },
    });
    const runs = await this.prisma.scrapeRun.findMany({
      where: { status: 'running', ownerHostname: hostname(), ownerPid: { not: null } },
      select: { id: true, ownerPid: true },
    });
    for (const run of runs) {
      if (run.ownerPid === null || run.ownerPid <= 0) continue;
      try {
        process.kill(run.ownerPid, 0);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EPERM') continue;
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
        await this.prisma.scrapeRun.updateMany({
          where: {
            id: run.id,
            status: 'running',
            ownerPid: run.ownerPid,
            ownerHostname: hostname(),
          },
          data: {
            status: 'failed',
            finishedAt: new Date(),
            errorMessage: DEAD_OWNER_MESSAGE,
          },
        });
      }
    }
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
