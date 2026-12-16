import { Injectable } from '@nestjs/common';
import { Command, CommandRunner, Option } from 'nest-commander';
import {
  classifyDatabaseFailure,
  DatabaseBusyError,
  isPrismaOrDriverError,
} from '../../../database/index.js';
import { ApplicationsService } from '../../../modules/applications/index.js';
import {
  AmbiguousSearchProfileError,
  InvalidScrapeOverridesError,
  InvalidSearchProfileError,
  type JobProvider,
  JobProviderRegistry,
  JobOfferQueryService,
  JobSourceDisabledError,
  type ScrapeOptions,
  ScrapeRunService,
  SearchProfileNotFoundError,
  SearchProfileService,
  type SourceRunResult,
  UnknownJobSourceError,
} from '../../../modules/discovery/index.js';
import { CliError } from '../../cli-error.js';
import { CliOutput } from '../../cli-output.js';
import { formatTable } from '../../format-table.js';
import { parseDuration } from '../../parse-duration.js';
import { collectList } from '../../parse-list.js';
import {
  escapeTerminalText,
  formatInvalidProfileError,
  rejectUnsafeTextChars,
} from '../../profile-helpers.js';

interface Options {
  source?: string[];
  profile?: string;
  keywords?: string[];
  location?: string;
  remote?: boolean;
  since?: string;
  withDetails?: boolean;
  details?: boolean;
}

/**
 * Installs interrupt handlers for the lifetime of a scrape.
 */
@Injectable()
export class ScrapeSignals {
  exit(code: number): void {
    process.exit(code);
  }

  listen(handler: (signal: 'SIGINT' | 'SIGTERM') => void): () => void {
    const onInt = () => {
      handler('SIGINT');
    };
    const onTerm = () => {
      handler('SIGTERM');
    };
    process.on('SIGINT', onInt);
    process.on('SIGTERM', onTerm);
    return () => {
      process.removeListener('SIGINT', onInt);
      process.removeListener('SIGTERM', onTerm);
    };
  }
}

@Command({ name: 'scrape', description: 'Search enabled job sources with a profile' })
export class ScrapeCommand extends CommandRunner {
  constructor(
    private readonly profiles: SearchProfileService,
    private readonly registry: JobProviderRegistry,
    private readonly scraper: ScrapeRunService,
    private readonly output: CliOutput,
    private readonly signals: ScrapeSignals,
    private readonly applications: ApplicationsService,
    private readonly offers: JobOfferQueryService,
  ) {
    super();
  }

  async run(_args: string[], options: Options = {}): Promise<void> {
    if (options.withDetails && options.details === false)
      throw new CliError('--with-details and --no-details cannot be used together');
    if (options.keywords?.length === 0) throw new CliError('--keywords needs at least one keyword');
    if (options.source?.length === 0) throw new CliError('--source needs at least one source');
    const since = options.since === undefined ? undefined : parseDuration(options.since);
    if (since !== undefined && since < 86_400_000)
      throw new CliError('--since must be at least 24h: sources filter by whole days');
    const days = since === undefined ? undefined : Math.ceil(since / 86_400_000);
    const entries = options.profile === undefined ? await this.profiles.list() : [];
    if (options.profile === undefined && entries.length === 0)
      throw new CliError('No search profiles. Run yajob profile add first.');
    if (options.profile === undefined && entries.length > 1)
      throw new CliError(
        `Choose a profile with --profile: ${entries.map((entry) => escapeTerminalText(entry.ok ? entry.profile.name : entry.name)).join(', ')}.`,
      );
    const first = entries[0];
    let profile: { readonly id: string; readonly name: string };
    try {
      if (options.profile === undefined && first !== undefined) {
        profile = first.ok ? first.profile : { id: first.id, name: first.name };
      } else {
        const row = await this.profiles.findRow(options.profile ?? '');
        profile = { id: row.id, name: row.name };
      }
    } catch (error) {
      if (
        error instanceof AmbiguousSearchProfileError ||
        error instanceof SearchProfileNotFoundError
      )
        throw new CliError(error.message);
      throw error;
    }
    const overrides: NonNullable<ScrapeOptions['overrides']> = {
      ...(options.keywords !== undefined && { includeKeywords: options.keywords }),
      ...(options.location !== undefined && { location: options.location }),
      ...(options.remote && { workModes: ['remote'] }),
      ...(days !== undefined && { postedWithinDays: days }),
    };
    let providers: readonly JobProvider[];
    try {
      providers =
        options.source === undefined
          ? this.registry.enabledProviders()
          : [...new Set(options.source)].map((source) => this.registry.resolve(source));
    } catch (error) {
      if (error instanceof UnknownJobSourceError || error instanceof JobSourceDisabledError)
        throw new CliError(`${error.message} See yajob sources.`);
      throw error;
    }
    const sources = providers.map((provider) => provider.metadata.source);
    const controller = new AbortController();
    let interruptCode = 130;
    let unregister: (() => void) | undefined;
    const removeListener = () => {
      const cleanup = unregister;
      unregister = undefined;
      cleanup?.();
    };
    const abort = (signal: 'SIGINT' | 'SIGTERM') => {
      if (controller.signal.aborted) {
        removeListener();
        const cleanup = this.scraper.failInterrupted();
        let exited = false;
        const exit = () => {
          if (!exited) {
            exited = true;
            this.signals.exit(signal === 'SIGTERM' ? 143 : 130);
          }
        };
        // Allow the 300 ms pending-start wait and two short cleanup writes.
        const timer = setTimeout(exit, 3_000);
        void cleanup
          .catch(() => undefined)
          .then(() => {
            clearTimeout(timer);
            exit();
          });
        return;
      }
      interruptCode = signal === 'SIGTERM' ? 143 : 130;
      controller.abort();
    };
    unregister = this.signals.listen(abort);
    try {
      let runs: readonly SourceRunResult[];
      try {
        ({ runs } = await this.scraper.scrape(profile.id, {
          sources,
          overrides,
          fetchDetails: options.details !== false,
          signal: controller.signal,
          onStart: (query, effectiveProfile, matchesSaved) => {
            if (options.withDetails)
              this.output.warn('--with-details is deprecated; detail fetching is now the default.');
            if (since !== undefined && since % 86_400_000 !== 0)
              this.output.warn(`--since ${options.since ?? ''} rounded up to ${String(days)} days`);
            this.output.warn(
              `Profile: ${escapeTerminalText(effectiveProfile.name)}${options.profile === undefined ? ' (automatically selected)' : ''}`,
            );
            this.output.warn(`Sources: ${sources.join(', ') || 'none'}`);
            this.output.warn(
              `Filters: keywords ${query.keywords.map(escapeTerminalText).join(', ')}; exclude ${effectiveProfile.excludeKeywords.map(escapeTerminalText).join(', ') || 'none'}; location ${query.location === null ? 'any' : escapeTerminalText(query.location)}; work modes ${query.workModes.join(', ') || 'any'}; posted within ${query.postedWithinDays === null ? 'any time' : `${String(query.postedWithinDays)} days`}`,
            );
            if (!matchesSaved)
              this.output.warn(
                `Matches are not saved to profile ${escapeTerminalText(effectiveProfile.name)} because --keywords/--location/--remote change what it matches.`,
              );
            for (const provider of providers) {
              if (provider.metadata.restriction !== null)
                this.output.warn(
                  `${provider.metadata.source} is an opt-in restricted source: ${provider.metadata.restriction.notice}`,
                );
            }
          },
        }));
      } catch (error) {
        if (controller.signal.aborted) {
          this.output.warn(
            escapeTerminalText(error instanceof Error ? error.message : String(error)),
          );
          throw new CliError('Interrupted: scrape cancelled.', interruptCode);
        }
        if (error instanceof InvalidSearchProfileError)
          throw formatInvalidProfileError(error, profile);
        if (
          error instanceof InvalidScrapeOverridesError ||
          error instanceof SearchProfileNotFoundError
        )
          throw new CliError(error.message);
        throw error;
      }
      const keys = ['found', 'matched', 'inserted', 'updated', 'duplicates', 'errors'] as const;
      const rows = runs.map((run) => [
        run.source,
        run.status,
        ...keys.map((key) => String(run[key])),
      ]);
      const totals = keys.map((key) => String(runs.reduce((sum, run) => sum + run[key], 0)));
      for (const line of formatTable([
        ['SOURCE', 'STATUS', 'FOUND', 'MATCHED', 'NEW', 'UPDATED', 'DUPLICATES', 'ERRORS'],
        ...rows,
        ['TOTAL', '', ...totals],
      ]))
        this.output.line(line);
      for (const run of runs) {
        if (run.errorMessage !== null) this.output.warn(`${run.source}: ${run.errorMessage}`);
        if (run.note !== null) {
          const hint = options.details === false ? ' Run without --no-details to recheck.' : '';
          this.output.warn(`${run.source}: ${run.note}${hint}`);
        }
      }
      if (!controller.signal.aborted)
        await this.linkApplications(() => controller.signal.aborted, controller.signal);
      if (controller.signal.aborted)
        throw new CliError('Interrupted: scrape cancelled.', interruptCode);
      if (runs.length === 0 || runs.some((run) => run.status === 'failed'))
        throw new CliError(runs.length === 0 ? 'No sources ran.' : 'One or more sources failed.');
    } finally {
      removeListener();
    }
  }

  /**
   * Links unlinked URL applications to stored offers with the same canonical key. Best effort:
   * failures are warnings.
   */
  private async linkApplications(isAborted: () => boolean, signal: AbortSignal): Promise<void> {
    try {
      const applications = await this.applications.unlinkedUrlKeys();
      if (isAborted()) return;
      const offers = await this.offers.findByCanonicalUrls(
        applications.map((row) => row.canonicalUrl),
        signal,
      );
      if (isAborted()) return;
      const candidates = applications.flatMap((row) => {
        const matches = offers.get(row.canonicalUrl);
        return matches?.length ? [{ applicationId: row.id, offers: matches }] : [];
      });
      // Repeated non-fatal messages are printed once and summarized with the failing ids.
      const repeats = new Map<string, { count: number; ids: string[] }>();
      try {
        for (const [index, candidate] of candidates.entries()) {
          if (isAborted()) break;
          const [result] = await this.applications.linkByUrl([candidate]);
          if (result?.outcome === 'error') {
            if (result.error instanceof DatabaseBusyError) throw result.error;
            const message = escapeTerminalText(
              result.error instanceof Error ? result.error.message : String(result.error),
            );
            if (
              isPrismaOrDriverError(result.error) &&
              classifyDatabaseFailure(result.error) === 'fatal'
            ) {
              this.output.warn(
                `Linking application ${escapeTerminalText(candidate.applicationId)} failed: ${message}`,
              );
              const remaining = candidates.length - index - 1;
              if (remaining > 0)
                this.output.warn(
                  `Linking applications stopped: ${String(remaining)} ${remaining === 1 ? 'candidate' : 'candidates'} not tried; the next scrape will retry.`,
                );
              break;
            }
            const seen = repeats.get(message);
            if (seen === undefined) {
              repeats.set(message, { count: 0, ids: [] });
              this.output.warn(
                `Linking application ${escapeTerminalText(candidate.applicationId)} failed: ${message}`,
              );
            } else {
              seen.count += 1;
              if (seen.ids.length < 5) seen.ids.push(candidate.applicationId);
            }
          } else if (result?.outcome === 'linked' && result.offer) {
            const { applicationId, offer } = result;
            this.output.line(
              `Linked application ${escapeTerminalText(applicationId)} to job offer ${escapeTerminalText(offer.id)}: ${escapeTerminalText(offer.title)} at ${escapeTerminalText(offer.company)}`,
            );
          }
        }
      } finally {
        for (const [message, { count, ids }] of repeats) {
          if (count === 0) continue;
          const listed = ids.map(escapeTerminalText).join(', ');
          const overflow = count - ids.length;
          const suffix = overflow > 0 ? ` and ${String(overflow)} more` : '';
          const target = count === 1 ? 'application' : 'applications';
          this.output.warn(
            `Linking applications: ${String(count)} more ${count === 1 ? 'failure' : 'failures'} with the same error (${target} ${listed}${suffix}): ${message}`,
          );
        }
      }
    } catch (error) {
      if (error instanceof DatabaseBusyError)
        this.output.warn(
          'Linking applications skipped: the database is busy; the next scrape will retry.',
        );
      else
        this.output.warn(
          `Linking applications failed: ${escapeTerminalText(error instanceof Error ? error.message : String(error))}`,
        );
    }
  }

  @Option({ flags: '--source <sources>', description: 'Comma-separated sources (repeatable)' })
  source(value: string, previous?: string[]): string[] {
    return collectList(value, previous);
  }
  @Option({ flags: '--profile <name|id>', description: 'Search profile name or id' }) profile(
    value: string,
  ): string {
    return value;
  }
  @Option({ flags: '--keywords <keywords>', description: 'Replace include keywords (repeatable)' })
  keywords(value: string, previous?: string[]): string[] {
    return collectList(value, previous);
  }
  @Option({ flags: '--location <location>', description: 'Replace profile location' }) location(
    value: string,
  ): string {
    rejectUnsafeTextChars(value, 'The location');
    return value;
  }
  @Option({ flags: '--remote', description: 'Only remote jobs' }) remote(): boolean {
    return true;
  }
  @Option({
    flags: '--since <duration>',
    description: 'Posted within a duration of at least 24h (rounded up to whole days)',
  })
  since(value: string): string {
    parseDuration(value);
    return value;
  }
  @Option({ flags: '--with-details', description: 'Fetch detail (the default; deprecated)' })
  withDetails(): boolean {
    return true;
  }
  @Option({ flags: '--no-details', description: 'Skip detail requests for two-phase listings' })
  details(): boolean {
    return false;
  }
}
