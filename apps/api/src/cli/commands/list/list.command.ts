import { Command, CommandRunner, Help, Option } from 'nest-commander';

import { JobOfferQueryService, JobProviderRegistry } from '../../../modules/discovery/index.js';
import { CliOutput } from '../../cli-output.js';
import { formatTable } from '../../format-table.js';
import {
  collectOption,
  OFFER_FILTER_HELP_FOOTER,
  type RawOfferFilterOptions,
  resolveOfferQueryFilter,
} from '../offer-filter-options.js';

const DEFAULT_LIST_LIMIT = 50;

function singleLine(text: string): string {
  return text.replace(/[\r\n\t]+/g, ' ').trim();
}

function formatDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** `yajob list`: prints stored job offers as a plain-text table. */
@Command({
  name: 'list',
  description: 'List stored job offers with optional filters',
})
export class ListCommand extends CommandRunner {
  constructor(
    private readonly offers: JobOfferQueryService,
    private readonly registry: JobProviderRegistry,
    private readonly output: CliOutput,
  ) {
    super();
  }

  async run(_args: string[], options: RawOfferFilterOptions = {}): Promise<void> {
    const filter = resolveOfferQueryFilter(options, this.registry, {
      defaultLimit: DEFAULT_LIST_LIMIT,
    });
    const result = await this.offers.query(filter);

    if (result.offers.length === 0) {
      this.output.line('No job offers found.');
      return;
    }

    const rows = result.offers.map((offer) => [
      singleLine(offer.title),
      singleLine(offer.company),
      offer.source,
      offer.workMode ?? '-',
      formatDate(offer.publishedAt ?? offer.firstSeenAt),
      offer.url,
    ]);

    for (const line of formatTable([
      ['TITLE', 'COMPANY', 'SOURCE', 'WORK MODE', 'DATE', 'URL'],
      ...rows,
    ])) {
      this.output.line(line);
    }

    if (result.total > result.offers.length) {
      this.output.warn(
        `Showing ${result.offers.length.toString()} of ${result.total.toString()} offers`,
      );
    }
  }

  @Option({
    flags: '--source <sources>',
    description: 'Filter by source id (comma-separated or repeatable)',
  })
  parseSource(value: string, previous?: string[]): string[] {
    return collectOption(value, previous);
  }

  @Option({
    flags: '--since <duration>',
    description: 'Only offers first seen within duration (e.g. 30m, 24h, 7d, 2w)',
  })
  parseSince(value: string): string {
    return value;
  }

  @Option({
    flags: '--keyword <text>',
    description: 'Filter by keyword on title, company or tags (repeatable or comma-separated)',
  })
  parseKeyword(value: string, previous?: string[]): string[] {
    return collectOption(value, previous);
  }

  @Option({
    flags: '--new',
    description: 'Only offers first seen in the most recent scrape run of their source',
  })
  parseNew(): boolean {
    return true;
  }

  @Option({
    flags: '--limit <n>',
    description: `Maximum number of offers to display (default: ${DEFAULT_LIST_LIMIT.toString()})`,
  })
  parseLimit(value: string): string {
    return value;
  }

  @Option({
    flags: '--all',
    description: 'Include cross-source duplicates and unpublished offers',
  })
  parseAll(): boolean {
    return true;
  }

  @Help('after')
  helpFooter(): string {
    return OFFER_FILTER_HELP_FOOTER;
  }
}
