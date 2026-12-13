import { Injectable } from '@nestjs/common';
import type { KeywordMatchResult } from '@yajob/shared';
import { hostname } from 'node:os';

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
    await this.prisma.scrapeRun.updateMany({
      where: { id: runId, status: 'running' },
      data: { ...metrics, finishedAt },
    });
  }

  async failInterrupted(runId: string): Promise<void> {
    await this.prisma.scrapeRun.updateMany({
      where: { id: runId, status: 'running' },
      data: { status: 'failed', finishedAt: new Date(), errorMessage: 'Interrupted (forced exit)' },
    });
  }

  async recoverStale(): Promise<void> {
    const runs = await this.prisma.scrapeRun.findMany({
      where: { status: 'running', ownerHostname: hostname(), ownerPid: { not: null } },
      select: { id: true, ownerPid: true },
    });
    for (const run of runs) {
      if (run.ownerPid === null || run.ownerPid <= 0) continue;
      try {
        process.kill(run.ownerPid, 0);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') continue;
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
            errorMessage: 'Scrape owner process no longer exists',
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
