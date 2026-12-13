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

/**
 * Unsafe terminal control and spoofing format characters:
 * - `\p{Cc}`: C0/C1 controls and DEL (prevents ANSI/CSI/OSC escape injection).
 * - `\p{Bidi_Control}`: bidi embeddings/overrides (U+202A–U+202E), isolates (U+2066–U+2069),
 *   and directional marks (U+061C, U+200E, U+200F) that can spoof visual display order in
 *   bidi-aware terminals.
 * - U+200B (ZWSP), U+2060 (Word Joiner), U+206A–U+206F (deprecated format controls),
 *   U+FEFF (BOM / ZWNBSP): invisible format characters with no shaping role in single-line cells
 *   that can hide text or spoof URLs and names.
 *
 * Keeps ZWJ (U+200D), ZWNJ (U+200C), soft hyphen (U+00AD) and variation selectors so emoji
 * sequences and scripts such as Persian and Hindi render intact.
 */
const UNSAFE_TERMINAL_CHARS = /[\p{Cc}\p{Bidi_Control}\u200B\u2060\u206A-\u206F\uFEFF]/gu;

/**
 * Collapses CR/LF/TAB into spaces, strips C0/C1 controls, bidi controls and invisible spoofing
 * format characters while keeping ZWJ/ZWNJ, soft hyphens and variation selectors, and normalizes
 * to NFC so untrusted scraped text cannot inject escape sequences or spoof display order.
 */
export function sanitizeTerminalCell(text: string): string {
  return text
    .replace(/[\r\n\t]+/g, ' ')
    .replace(UNSAFE_TERMINAL_CHARS, '')
    .normalize('NFC')
    .trim();
}

function formatLocalDate(date: Date): string {
  const year = date.getFullYear().toString().padStart(4, '0');
  const month = (date.getMonth() + 1).toString().padStart(2, '0');
  const day = date.getDate().toString().padStart(2, '0');
  return `${year}-${month}-${day}`;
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

    const rows = result.offers.map((offer) =>
      [
        offer.title,
        offer.company,
        offer.source,
        offer.workMode ?? '-',
        formatLocalDate(offer.firstSeenAt),
        offer.url,
      ].map(sanitizeTerminalCell),
    );

    for (const line of formatTable([
      ['TITLE', 'COMPANY', 'SOURCE', 'WORK MODE', 'FOUND', 'URL'],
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
    description: 'Only offers first found by the latest finished scrape of each source and profile',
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
