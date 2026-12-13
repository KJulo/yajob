import { stat, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import { Command, CommandRunner, Help, Option } from 'nest-commander';

import {
  JobOfferQueryService,
  JobProviderRegistry,
  type QueriedJobOffer,
} from '../../../modules/discovery/index.js';
import { CliError } from '../../cli-error.js';
import { CliOutput } from '../../cli-output.js';
import { type CsvCell, formatCsv } from '../../format-csv.js';
import {
  collectOption,
  OFFER_FILTER_HELP_FOOTER,
  type RawOfferFilterOptions,
  resolveOfferQueryFilter,
} from '../offer-filter-options.js';

type ExportFormat = 'csv' | 'json';

interface RawExportOptions extends RawOfferFilterOptions {
  readonly format: string;
  readonly out?: string;
}

const EXPORT_CSV_HEADERS = [
  'id',
  'title',
  'company',
  'source',
  'workMode',
  'location',
  'seniority',
  'salaryRaw',
  'salaryMin',
  'salaryMax',
  'salaryCurrency',
  'salaryPeriod',
  'publishedAt',
  'firstSeenAt',
  'lastSeenAt',
  'url',
  'tags',
] as const;

function parseFormat(raw: string): ExportFormat {
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'csv' || normalized === 'json') {
    return normalized;
  }
  throw new CliError(`Unsupported format "${raw}". Expected "csv" or "json".`);
}

function toCsvRow(offer: QueriedJobOffer): CsvCell[] {
  return [
    offer.id,
    offer.title,
    offer.company,
    offer.source,
    offer.workMode,
    offer.locationRaw,
    offer.seniority,
    offer.salaryRaw,
    offer.salaryMin,
    offer.salaryMax,
    offer.salaryCurrency,
    offer.salaryPeriod,
    offer.publishedAt?.toISOString() ?? null,
    offer.firstSeenAt.toISOString(),
    offer.lastSeenAt.toISOString(),
    offer.url,
    offer.tags.join('; '),
  ];
}

function toJsonRecord(offer: QueriedJobOffer) {
  return {
    id: offer.id,
    title: offer.title,
    company: offer.company,
    source: offer.source,
    workMode: offer.workMode,
    location: offer.locationRaw,
    seniority: offer.seniority,
    salaryRaw: offer.salaryRaw,
    salaryMin: offer.salaryMin,
    salaryMax: offer.salaryMax,
    salaryCurrency: offer.salaryCurrency,
    salaryPeriod: offer.salaryPeriod,
    publishedAt: offer.publishedAt?.toISOString() ?? null,
    firstSeenAt: offer.firstSeenAt.toISOString(),
    lastSeenAt: offer.lastSeenAt.toISOString(),
    url: offer.url,
    tags: [...offer.tags],
  };
}

function formatExport(offers: readonly QueriedJobOffer[], format: ExportFormat): string {
  if (format === 'csv') {
    return formatCsv(EXPORT_CSV_HEADERS, offers.map(toCsvRow));
  }
  return `${JSON.stringify(offers.map(toJsonRecord), null, 2)}\n`;
}

function errorCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

async function assertWritableOutPath(outPath: string): Promise<void> {
  if (outPath.trim() === '') {
    throw new CliError('Output file path cannot be empty.');
  }
  const directory = dirname(outPath);
  try {
    const stats = await stat(directory);
    if (!stats.isDirectory()) {
      throw new CliError(`Output directory is not a directory: ${directory}`);
    }
  } catch (error) {
    if (error instanceof CliError) {
      throw error;
    }
    if (errorCode(error) === 'ENOENT') {
      throw new CliError(`Output directory does not exist: ${directory}`);
    }
    const message = error instanceof Error ? error.message : String(error);
    throw new CliError(`Cannot access output directory "${directory}": ${message}`);
  }
}

/** `yajob export`: exports stored job offers as RFC 4180 CSV (UTF-8 with BOM) or JSON. */
@Command({
  name: 'export',
  description: 'Export stored job offers as CSV or JSON',
})
export class ExportCommand extends CommandRunner {
  constructor(
    private readonly offers: JobOfferQueryService,
    private readonly registry: JobProviderRegistry,
    private readonly output: CliOutput,
  ) {
    super();
  }

  async run(_args: string[], options: RawExportOptions): Promise<void> {
    const format = parseFormat(options.format);
    if (options.out !== undefined) {
      await assertWritableOutPath(options.out);
    }

    const filter = resolveOfferQueryFilter(options, this.registry);
    const { offers } = await this.offers.query(filter);
    const content = formatExport(offers, format);

    if (options.out !== undefined) {
      try {
        await writeFile(options.out, content, 'utf8');
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new CliError(`Cannot write to "${options.out}": ${message}`);
      }
      const noun = offers.length === 1 ? 'offer' : 'offers';
      this.output.warn(`Exported ${offers.length.toString()} ${noun} to ${options.out}`);
      return;
    }

    this.output.write(content);
  }

  @Option({
    flags: '--format <format>',
    description: 'Output format: csv or json',
    required: true,
  })
  parseFormat(value: string): string {
    return value;
  }

  @Option({
    flags: '--out <file>',
    description: 'Write output to a file instead of stdout',
  })
  parseOut(value: string): string {
    return value;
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
    description: 'Only offers first found by the latest finished scrape of each source and profile',
  })
  parseNew(): boolean {
    return true;
  }

  @Option({
    flags: '--limit <n>',
    description: 'Maximum number of offers to export (default: all)',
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
