import { Injectable, Logger } from '@nestjs/common';
import type { KeywordMatchResult } from '@yajob/shared';
import { randomUUID } from 'node:crypto';
import { readFileSync, readlinkSync } from 'node:fs';
import { hostname } from 'node:os';

import { PrismaService, type ScrapeRunStatus } from '../../../database/index.js';

const STALE_RUN_AGE_MS = 12 * 60 * 60 * 1000;
const DEAD_OWNER_MESSAGE = 'Scrape owner process no longer exists';
const EXPIRED_RUN_MESSAGE = 'Scrape run exceeded the 12-hour recovery limit';

// Linux start ticks, boot id, and PID namespace distinguish PID reuse within one namespace.
function processIdentity(pid: number): string | null {
  try {
    const stat = readFileSync(`/proc/${String(pid)}/stat`, 'utf8');
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    const start = fields[19];
    if (start === undefined) return null;
    const bootId = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
    const pidNs = readlinkSync('/proc/self/ns/pid').trim();
    return `${bootId}:${pidNs}:${start}`;
  } catch {
    return null;
  }
}

interface ParsedIdentity {
  readonly bootId: string;
  readonly pidNs: string;
  readonly start: string;
}

function parseIdentity(value: string): ParsedIdentity | null {
  const match = /^([0-9a-f-]{36}):(pid:\[[0-9]+\]):([0-9]+)$/i.exec(value);
  if (match?.[1] === undefined || match[2] === undefined || match[3] === undefined) return null;
  return { bootId: match[1], pidNs: match[2], start: match[3] };
}

const localHostname = hostname();
const fallbackKey = Symbol.for('yajob.scrapeRun.processIdentity');
const shared = globalThis as unknown as Record<symbol, string | undefined>;
// Without /proc, the local UUID cannot detect PID reuse across processes.
const identity = processIdentity(process.pid) ?? (shared[fallbackKey] ??= `local:${randomUUID()}`);
const ownIdentity = parseIdentity(identity);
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

/** Raised when a source attempts to open a run after forced cleanup has started. */
export class ScrapeRunLateStartError extends Error {
  override readonly name = 'ScrapeRunLateStartError';

  constructor() {
    super('Cannot start a run during forced cleanup');
  }
}

/** Persistence of `ScrapeRun` bookkeeping and `JobOfferMatch` rows for the orchestrator. */
@Injectable()
export class ScrapeRunStore {
  private readonly logger = new Logger(ScrapeRunStore.name);
  private readonly pendingStarts = new Set<Promise<{ id: string }>>();
  private readonly rejectedLateRunIds = new Set<string>();
  // Forced cleanup is terminal for this singleton: the CLI waits up to 3 s for cleanup and exits.
  private interrupted = false;
  constructor(private readonly prisma: PrismaService) {}

  /** Opens a `running` run of one source (`searchProfileId` is `null` when overrides change what the profile matches). Resolves its id. */
  async start(source: string, searchProfileId: string | null, startedAt: Date): Promise<string> {
    if (this.interrupted) throw new ScrapeRunLateStartError();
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
      .then(async (run) => {
        // The flag may change while the create is pending.
        if (this.isInterrupted()) {
          await this.failLateStart(run.id);
          return { id: run.id, interrupted: true };
        }
        return { id: run.id, interrupted: false };
      });
    this.pendingStarts.add(pending);
    try {
      const run = await pending;
      if (run.interrupted || this.isInterrupted()) {
        if (!run.interrupted) {
          await this.failLateStart(run.id);
        }
        throw new ScrapeRunLateStartError();
      }
      return run.id;
    } finally {
      this.pendingStarts.delete(pending);
    }
  }

  private async failLateStart(id: string): Promise<void> {
    try {
      await this.prisma.scrapeRun.updateMany({
        where: { id, ownerPid: process.pid, ownerHostname: owner, status: 'running' },
        data: {
          status: 'failed',
          finishedAt: new Date(),
          errorMessage: 'Interrupted (forced exit)',
        },
      });
      this.rejectedLateRunIds.add(id);
    } catch (error) {
      this.logger.warn(`Could not fail interrupted scrape run ${id}: ${String(error)}`);
    }
  }

  private isInterrupted(): boolean {
    return this.interrupted;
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
    // Keep starts blocked: a late create is failed once by start() (or detached cleanup if needed).
    this.interrupted = true;
    const failRunning = async (skipRejectedLateRuns: boolean) => {
      const skipped = skipRejectedLateRuns ? [...this.rejectedLateRunIds] : [];
      await this.prisma.scrapeRun.updateMany({
        where: {
          ownerPid: process.pid,
          ownerHostname: owner,
          status: 'running',
          ...(skipped.length > 0 && { id: { notIn: skipped } }),
        },
        data: {
          status: 'failed',
          finishedAt: new Date(),
          errorMessage: 'Interrupted (forced exit)',
        },
      });
    };
    let firstFailed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      try {
        await failRunning(false);
      } catch {
        firstFailed = true;
      }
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
              if (this.rejectedLateRunIds.has(id)) return;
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
      try {
        await failRunning(true);
      } catch (error) {
        if (firstFailed) throw error;
        this.logger.warn(`Could not finish forced scrape cleanup: ${String(error)}`);
      }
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
      const stored = parseIdentity(storedIdentity);
      const parsed = stored !== null && ownIdentity !== null;
      let dead = parsed && stored.bootId !== ownIdentity.bootId;
      if (!dead) {
        // Foreign namespaces may contain live owners; stale rows there expire after 12 hours.
        if (parsed && stored.pidNs !== ownIdentity.pidNs) continue;
        try {
          process.kill(run.ownerPid, 0);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ESRCH') dead = true;
          else if ((error as NodeJS.ErrnoException).code !== 'EPERM') {
            this.logger.warn(
              `Could not check scrape owner ${String(run.ownerPid)}: ${String(error)}`,
            );
            continue;
          }
        }
        // EPERM still permits an identity comparison when /proc is readable.
        const current = !dead && parsed ? parseIdentity(processIdentity(run.ownerPid) ?? '') : null;
        if (parsed && current !== null && current.bootId === ownIdentity.bootId)
          dead = stored.start !== current.start;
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
