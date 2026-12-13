import type { WorkMode } from '@yajob/shared';
import { Command, CommandRunner, Option, SubCommand } from 'nest-commander';

import {
  buildSearchQuery,
  InvalidSearchProfileError,
  type ParsedSearchProfile,
  PROFILE_WORK_MODES,
  SearchProfileService,
} from '../../../modules/discovery/index.js';
import { CliError } from '../../cli-error.js';
import { CliOutput } from '../../cli-output.js';
import { formatTable } from '../../format-table.js';
import { collectList } from '../../parse-list.js';

interface AddOptions {
  readonly include?: string[];
  readonly exclude?: string[];
  readonly location?: string;
  readonly workMode?: string[];
}

const ANY_LOCATION = 'anywhere';
const ANY_WORK_MODE = 'any';

/** `yajob profile add <name>`: creates a search profile. */
@SubCommand({
  name: 'add',
  arguments: '<name>',
  description: 'Create a search profile',
  argsDescription: { name: 'Profile name, e.g. "Frontend" (unique, case is ignored)' },
})
export class ProfileAddCommand extends CommandRunner {
  constructor(
    private readonly profiles: SearchProfileService,
    private readonly output: CliOutput,
  ) {
    super();
  }

  async run(args: string[], options: AddOptions = {}): Promise<void> {
    const [name = ''] = expectArguments(args, 1);
    const profile = await this.profiles.create({
      name,
      includeKeywords: options.include ?? [],
      excludeKeywords: options.exclude ?? [],
      location: options.location ?? null,
      workModes: parseWorkModes(options.workMode ?? []),
    });
    this.output.line(`Created search profile "${profile.name}" (${profile.id}).`);
    printProfile(this.output, profile);
  }

  @Option({
    flags: '-i, --include <keywords>',
    description: 'Keywords to search for, comma-separated (repeatable; at least one)',
  })
  parseInclude(value: string, previous?: string[]): string[] {
    rejectControlChars(value, 'A keyword');
    return collectList(value, previous);
  }

  @Option({
    flags: '-x, --exclude <keywords>',
    description: 'Keywords that discard a job, comma-separated (repeatable)',
  })
  parseExclude(value: string, previous?: string[]): string[] {
    rejectControlChars(value, 'A keyword');
    return collectList(value, previous);
  }

  @Option({
    flags: '-l, --location <location>',
    description: 'Location passed to the sources, e.g. "Chile" (default: anywhere)',
  })
  parseLocation(value: string): string {
    rejectControlChars(value, 'The location');
    return value;
  }

  @Option({
    flags: '-w, --work-mode <modes>',
    description: `Accepted work modes, comma-separated: ${PROFILE_WORK_MODES.join(', ')} (default: any)`,
  })
  parseWorkMode(value: string, previous?: string[]): string[] {
    return collectList(value, previous);
  }
}

/** `yajob profile list`: every search profile. */
@SubCommand({ name: 'list', aliases: ['ls'], description: 'List the search profiles' })
export class ProfileListCommand extends CommandRunner {
  constructor(
    private readonly profiles: SearchProfileService,
    private readonly output: CliOutput,
  ) {
    super();
  }

  async run(args: string[]): Promise<void> {
    expectArguments(args, 0);
    const entries = await this.profiles.list();
    if (entries.length === 0) {
      this.output.line('No search profiles yet. Create one with "yajob profile add".');
      return;
    }
    const rows = entries.map((entry) =>
      entry.ok
        ? [
            entry.profile.name,
            entry.profile.includeKeywords.join(', '),
            entry.profile.excludeKeywords.join(', '),
            entry.profile.location ?? ANY_LOCATION,
            workModesLabel(entry.profile),
          ]
        : [entry.name, '(invalid profile, see "yajob profile show")', '', '', ''],
    );
    for (const line of formatTable([
      ['NAME', 'INCLUDE', 'EXCLUDE', 'LOCATION', 'WORK MODES'],
      ...rows,
    ])) {
      this.output.line(line);
    }
  }
}

/** `yajob profile show <name>`: one profile and the terms a scrape searches for. */
@SubCommand({
  name: 'show',
  arguments: '<name>',
  description: 'Show a search profile and the terms a scrape searches for',
  argsDescription: { name: 'Profile name (case is ignored) or id' },
})
export class ProfileShowCommand extends CommandRunner {
  constructor(
    private readonly profiles: SearchProfileService,
    private readonly output: CliOutput,
  ) {
    super();
  }

  async run(args: string[]): Promise<void> {
    const [ref = ''] = expectArguments(args, 1);
    const row = await this.profiles.findRow(ref);
    let profile: ParsedSearchProfile;
    let keywords: readonly string[];
    try {
      profile = this.profiles.parseRow(row);
      // Keywords are expanded (synonyms, EN/ES variants) before they reach the sources.
      keywords = buildSearchQuery(profile).keywords;
    } catch (error) {
      if (!(error instanceof InvalidSearchProfileError)) throw error;
      // Show what is stored, so the user can tell what to fix (or remove and add it again).
      this.output.line(`Name:       ${JSON.stringify(row.name)}`);
      this.output.line(`ID:         ${row.id}`);
      this.output.line(`Include:    ${JSON.stringify(row.includeKeywords)}`);
      this.output.line(`Exclude:    ${JSON.stringify(row.excludeKeywords)}`);
      this.output.line(
        `Location:   ${row.location === null ? ANY_LOCATION : JSON.stringify(row.location)}`,
      );
      this.output.line(`Work modes: ${JSON.stringify(row.workModes)}`);
      // The service names the profile by id; the user typed its name.
      throw formatInvalidProfileError(error, row);
    }
    printProfile(this.output, profile);
    this.output.line(`Created:    ${row.createdAt.toISOString()}`);
    this.output.line(`Updated:    ${row.updatedAt.toISOString()}`);
    this.output.line();
    this.output.line(
      `A scrape searches for ${String(keywords.length)} ${keywords.length === 1 ? 'term' : 'terms'}:`,
    );
    for (const keyword of keywords) {
      this.output.line(`  ${keyword}`);
    }
  }
}

/** `yajob profile remove <name>`: deletes a profile and its matches. */
@SubCommand({
  name: 'remove',
  aliases: ['rm'],
  arguments: '<name>',
  description: 'Delete a search profile and its matches (its scrape runs are kept)',
  argsDescription: { name: 'Profile name (case is ignored) or id' },
})
export class ProfileRemoveCommand extends CommandRunner {
  constructor(
    private readonly profiles: SearchProfileService,
    private readonly output: CliOutput,
  ) {
    super();
  }

  async run(args: string[]): Promise<void> {
    const [ref = ''] = expectArguments(args, 1);
    const removed = await this.profiles.remove(ref);
    this.output.line(
      `Removed search profile "${removed.name}" and its ${String(removed.matches)} ${removed.matches === 1 ? 'match' : 'matches'}.`,
    );
  }
}

/** `yajob profile`: groups the subcommands; alone, it prints its help. */
@Command({
  name: 'profile',
  description: 'Manage search profiles (keywords and filters to scrape with)',
  subCommands: [ProfileAddCommand, ProfileListCommand, ProfileShowCommand, ProfileRemoveCommand],
})
export class ProfileCommand extends CommandRunner {
  run(args: string[]): Promise<void> {
    // commander hands an unknown subcommand (`yajob profile shwo`) to this action.
    const [unknown] = args;
    if (unknown !== undefined) {
      throw new CliError(`Unknown subcommand "${unknown}". Run "yajob profile --help".`);
    }
    this.command.outputHelp();
    return Promise.resolve();
  }
}

/**
 * commander ignores extra arguments by default, so `profile add Front end` would silently drop
 * "end". Refuse them instead (quote a name that has spaces).
 */
function expectArguments(args: readonly string[], count: number): string[] {
  if (args.length > count) {
    throw new CliError(
      `Too many arguments: ${args
        .slice(count)
        .map((arg) => `"${arg}"`)
        .join(' ')}. Quote a name that contains spaces.`,
    );
  }
  return [...args];
}

function parseWorkModes(values: readonly string[]): WorkMode[] {
  const modes: WorkMode[] = [];
  const unknown: string[] = [];
  for (const value of values) {
    const mode = PROFILE_WORK_MODES.find((candidate) => candidate === value.toLowerCase());
    if (mode === undefined) unknown.push(value);
    else modes.push(mode);
  }
  if (unknown.length > 0) {
    throw new CliError(
      `Unknown work mode ${unknown.map((mode) => `"${mode}"`).join(', ')}. Use: ${PROFILE_WORK_MODES.join(', ')}.`,
    );
  }
  return modes;
}

function workModesLabel(profile: ParsedSearchProfile): string {
  return profile.workModes.length === 0 ? ANY_WORK_MODE : profile.workModes.join(', ');
}

function printProfile(output: CliOutput, profile: ParsedSearchProfile): void {
  output.line(`Name:       ${profile.name}`);
  output.line(`ID:         ${profile.id}`);
  output.line(`Include:    ${profile.includeKeywords.join(', ')}`);
  output.line(`Exclude:    ${profile.excludeKeywords.join(', ') || '(none)'}`);
  output.line(`Location:   ${profile.location ?? ANY_LOCATION}`);
  output.line(`Work modes: ${workModesLabel(profile)}`);
}

/** Render stored profile errors consistently for CLI users. */
export function formatInvalidProfileError(
  error: InvalidSearchProfileError,
  profile: { id: string; name: string },
): CliError {
  return new CliError(
    error.message
      .replace(
        `Search profile "${profile.id}"`,
        () => `Search profile "${JSON.stringify(profile.name).slice(1, -1)}"`,
      )
      .replace(/\s*\n\s*/g, ' '),
  );
}

export function rejectControlChars(value: string, field: string): void {
  if (/\p{Cc}/u.test(value.trim()))
    throw new CliError(`${field} cannot contain control characters.`);
}
