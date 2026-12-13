import { Command, CommandRunner, Option } from 'nest-commander';
import {
  buildSearchQuery,
  JobProviderRegistry,
  JobSourceDisabledError,
  ScrapeRunService,
  SearchProfileService,
  UnknownJobSourceError,
  type ScrapeOptions,
  type SourceRunResult,
} from '../../../modules/discovery/index.js';
import { CliError } from '../../cli-error.js';
import { CliOutput } from '../../cli-output.js';
import { formatTable } from '../../format-table.js';
import { parseDuration } from '../../parse-duration.js';
import { collectList } from '../../parse-list.js';

interface Options {
  source?: string[];
  profile?: string;
  keywords?: string[];
  location?: string;
  remote?: boolean;
  since?: number;
  withDetails?: boolean;
}

@Command({ name: 'scrape', description: 'Search enabled job sources with a profile' })
export class ScrapeCommand extends CommandRunner {
  constructor(
    private readonly profiles: SearchProfileService,
    private readonly registry: JobProviderRegistry,
    private readonly scraper: ScrapeRunService,
    private readonly output: CliOutput,
  ) {
    super();
  }

  async run(_args: string[], options: Options = {}): Promise<void> {
    const entries = options.profile === undefined ? await this.profiles.list() : [];
    if (options.profile === undefined && entries.length === 0)
      throw new CliError('No search profiles. Run yajob profile add first.');
    if (options.profile === undefined && entries.length > 1)
      throw new CliError(
        `Choose a profile with --profile: ${entries.map((entry) => (entry.ok ? entry.profile.name : entry.name)).join(', ')}.`,
      );
    const first = entries[0];
    const profile =
      options.profile === undefined && first?.ok
        ? first.profile
        : await this.profiles.find(options.profile ?? (first && !first.ok ? first.id : ''));
    const overrides: NonNullable<ScrapeOptions['overrides']> = {
      ...(options.keywords !== undefined && { includeKeywords: options.keywords }),
      ...(options.location !== undefined && { location: options.location }),
      ...(options.remote && { workModes: ['remote'] }),
      ...(options.since !== undefined && {
        postedWithinDays: Math.max(1, Math.ceil(options.since / 86_400_000)),
      }),
    };
    const query = buildSearchQuery(
      { ...profile, ...overrides },
      overrides.postedWithinDays ?? null,
    );
    let sources: string[];
    try {
      sources =
        options.source === undefined
          ? this.registry.enabledProviders().map((provider) => provider.metadata.source)
          : [...new Set(options.source)].map(
              (source) => this.registry.resolve(source).metadata.source,
            );
    } catch (error) {
      if (error instanceof UnknownJobSourceError || error instanceof JobSourceDisabledError)
        throw new CliError(`${error.message} See yajob sources.`);
      throw error;
    }
    this.output.warn(
      `Profile: ${profile.name}${options.profile === undefined ? ' (automatically selected)' : ''}`,
    );
    this.output.warn(`Sources: ${sources.join(', ') || 'none'}`);
    this.output.warn(
      `Filters: keywords ${query.keywords.join(', ')}; exclude ${profile.excludeKeywords.join(', ') || 'none'}; location ${query.location ?? 'any'}; work modes ${query.workModes.join(', ') || 'any'}; posted within ${query.postedWithinDays === null ? 'any time' : `${String(query.postedWithinDays)} days`}`,
    );
    const controller = new AbortController();
    const abort = () => {
      controller.abort();
    };
    process.on('SIGINT', abort);
    let runs: readonly SourceRunResult[];
    try {
      ({ runs } = await this.scraper.scrape(profile.id, {
        sources,
        overrides,
        fetchDetails: options.withDetails === true,
        signal: controller.signal,
      }));
    } finally {
      process.removeListener('SIGINT', abort);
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
    for (const run of runs)
      if (run.status !== 'succeeded' && run.errorMessage !== null)
        this.output.warn(`${run.source}: ${run.errorMessage}`);
    if (runs.length === 0 || runs.some((run) => run.status === 'failed'))
      throw new CliError(runs.length === 0 ? 'No sources ran.' : 'One or more sources failed.');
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
    return value;
  }
  @Option({ flags: '--remote', description: 'Only remote jobs' }) remote(): boolean {
    return true;
  }
  @Option({ flags: '--since <duration>', description: 'Posted within a duration, e.g. 24h' }) since(
    value: string,
  ): number {
    return parseDuration(value);
  }
  @Option({ flags: '--with-details', description: 'Fetch detail for two-phase listings' })
  withDetails(): boolean {
    return true;
  }
}
