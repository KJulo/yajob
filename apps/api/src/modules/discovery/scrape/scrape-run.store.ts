import { Injectable, Logger } from '@nestjs/common';
import type { KeywordMatchResult } from '@yajob/shared';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { hostname } from 'node:os';

import { PrismaService, type ScrapeRunStatus } from '../../../database/index.js';

const STALE_RUN_AGE_MS = 12 * 60 * 60 * 1000;
const DEAD_OWNER_MESSAGE = 'Scrape owner process no longer exists';
const EXPIRED_RUN_MESSAGE = 'Scrape run exceeded the 12-hour recovery limit';

// Linux start ticks are stable for a process and, with the boot id, distinguish PID reuse.
function processIdentity(pid: number): string | null {
  try {
    const stat = readFileSync(`/proc/${String(pid)}/stat`, 'utf8');
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    const start = fields[19];
    if (start === undefined) return null;
    return `${readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim()}:${start}`;
  } catch {
    return null;
  }
}

const localHostname = hostname();
const fallbackKey = Symbol.for('yajob.scrapeRun.processIdentity');
const shared = globalThis as unknown as Record<symbol, string | undefined>;
const identity = processIdentity(process.pid) ?? (shared[fallbackKey] ??= `local:${randomUUID()}`);
// Keep legacy hostname-only rows readable without a schema migration.
const owner = `${localHostname}\n${identity}`;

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
  private readonly pendingStarts = new Set<Promise<{ id: string }>>();
  private interrupted = false;
  constructor(private readonly prisma: PrismaService) {}

  /** Opens a `running` run of one source (`searchProfileId` is `null` when overrides change what the profile matches). Resolves its id. */
  async start(source: string, searchProfileId: string | null, startedAt: Date): Promise<string> {
    if (this.interrupted) throw new Error('Cannot start a run during forced cleanup');
    const pending = this.prisma.scrapeRun
      .create({
        data: {
          source,
          searchProfileId,
          status: 'running',
          startedAt,
          ownerPid: process.pid,
          ownerHostname: owner,
        },
        select: { id: true },
      })
      // Prisma's promise is lazy; start it now so forced cleanup can await it.
      .then((run) => run);
    this.pendingStarts.add(pending);
    try {
      return (await pending).id;
    } finally {
      this.pendingStarts.delete(pending);
    }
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
    // Keep starts blocked: a late create can still be failed by detached cleanup.
    this.interrupted = true;
    const failRunning = async () => {
      await this.prisma.scrapeRun.updateMany({
        where: { ownerPid: process.pid, ownerHostname: owner, status: 'running' },
        data: {
          status: 'failed',
          finishedAt: new Date(),
          errorMessage: 'Interrupted (forced exit)',
        },
      });
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await failRunning();
      const pending = [...this.pendingStarts];
      const settled = await Promise.race([
        Promise.allSettled(pending).then(() => true),
        new Promise<false>((resolve) => {
          timer = setTimeout(() => {
            resolve(false);
          }, 300);
        }),
      ]);
      if (!settled) {
        // A start still unresolved when the process exits relies on recoverStale.
        for (const start of pending) {
          void start
            .then(async ({ id }) => {
              await this.prisma.scrapeRun.updateMany({
                where: { id, ownerPid: process.pid, ownerHostname: owner, status: 'running' },
                data: {
                  status: 'failed',
                  finishedAt: new Date(),
                  errorMessage: 'Interrupted (forced exit)',
                },
              });
            })
            .catch(() => undefined);
        }
      }
      await failRunning();
    } finally {
      clearTimeout(timer);
    }
  }

  async recoverStale(): Promise<void> {
    await this.prisma.scrapeRun.updateMany({
      where: { status: 'running', startedAt: { lt: new Date(Date.now() - STALE_RUN_AGE_MS) } },
      data: { status: 'failed', finishedAt: new Date(), errorMessage: EXPIRED_RUN_MESSAGE },
    });
    const runs = await this.prisma.scrapeRun.findMany({
      where: {
        status: 'running',
        ownerPid: { not: null },
        OR: [
          { ownerHostname: localHostname },
          { ownerHostname: { startsWith: `${localHostname}\n` } },
        ],
      },
      select: { id: true, ownerPid: true, ownerHostname: true },
    });
    for (const run of runs) {
      if (
        run.ownerHostname !== localHostname &&
        !run.ownerHostname?.startsWith(`${localHostname}\n`)
      )
        continue;
      if (run.ownerPid === null || run.ownerPid <= 0) continue;
      const storedIdentity = run.ownerHostname.slice(localHostname.length + 1);
      const stored = /^([0-9a-f-]{36}):([0-9]+)$/i.exec(storedIdentity);
      const own = /^([0-9a-f-]{36}):([0-9]+)$/i.exec(identity);
      let dead = Boolean(stored && own && stored[1] !== own[1]);
      if (!dead) {
        try {
          process.kill(run.ownerPid, 0);
          const current = stored && own ? processIdentity(run.ownerPid) : null;
          dead =
            current !== null && current.split(':')[0] === own?.[1] && storedIdentity !== current;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'EPERM') continue;
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
            this.logger.warn(
              `Could not check scrape owner ${String(run.ownerPid)}: ${String(error)}`,
            );
            continue;
          }
          dead = true;
        }
      }
      if (dead) {
        await this.prisma.scrapeRun.updateMany({
          where: {
            id: run.id,
            status: 'running',
            ownerPid: run.ownerPid,
            ownerHostname: run.ownerHostname,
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
