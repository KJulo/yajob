import { Command, CommandRunner, Option } from 'nest-commander';

import {
  ApplicationNotFoundError,
  ApplicationsService,
  FollowUpOnFinalApplicationError,
} from '../../../modules/applications/index.js';
import { trimAsciiWhitespace } from '../../../modules/discovery/index.js';
import { CliError } from '../../cli-error.js';
import { CliOutput } from '../../cli-output.js';
import { formatLocalDateTime } from '../../format-local-date.js';
import { formatTable, sanitizeTerminalUrl } from '../../format-table.js';
import { parseDuration } from '../../parse-duration.js';
import { escapeTerminalText } from '../../profile-helpers.js';

@Command({ name: 'reminders', description: 'List due application follow-ups' })
export class RemindersCommand extends CommandRunner {
  constructor(
    private readonly applications: ApplicationsService,
    private readonly output: CliOutput,
  ) {
    super();
  }

  async run(): Promise<void> {
    const applications = await this.applications.dueFollowUps();
    if (applications.length === 0) {
      this.output.line('No follow-ups due.');
      return;
    }
    const rows = applications.map((application) => {
      if (application.followUpAt === null) throw new Error('Due follow-up has no date.');
      return [
        application.id,
        application.status,
        application.title ?? '-',
        application.company ?? '-',
        formatLocalDateTime(application.followUpAt),
        sanitizeTerminalUrl(application.url),
      ];
    });
    for (const line of formatTable([['ID', 'STATUS', 'TITLE', 'COMPANY', 'DUE', 'URL'], ...rows]))
      this.output.line(line);
  }
}

@Command({
  name: 'remind',
  arguments: '<applicationId>',
  description: 'Set or clear a follow-up reminder',
})
export class RemindCommand extends CommandRunner {
  constructor(
    private readonly applications: ApplicationsService,
    private readonly output: CliOutput,
  ) {
    super();
  }

  async run(args: string[], options: { in?: string; clear?: boolean } = {}): Promise<void> {
    const id = trimAsciiWhitespace(args[0] ?? '');
    if ((options.in === undefined) === !options.clear)
      throw new CliError('Use either --in <duration> or --clear.');
    const delay = options.in === undefined ? null : parseDuration(options.in);
    try {
      const application = await this.applications.setFollowUp(id, delay);
      if (delay !== null && application.followUpAt === null)
        throw new Error('Set follow-up has no date.');
      this.output.line(
        application.followUpAt === null
          ? `Follow-up for application ${escapeTerminalText(id)} cleared.`
          : `Follow-up for application ${escapeTerminalText(id)} set to ${formatLocalDateTime(application.followUpAt)}.`,
      );
    } catch (error) {
      if (error instanceof ApplicationNotFoundError)
        throw new CliError(`No application with id "${escapeTerminalText(id)}".`);
      if (error instanceof FollowUpOnFinalApplicationError)
        throw new CliError(
          `Application ${escapeTerminalText(id)} is ${error.status}; final applications have no follow-up.`,
        );
      throw error;
    }
  }

  @Option({ flags: '--in <duration>', description: 'Set a reminder after a duration' })
  parseIn(value: string): string {
    return value;
  }

  @Option({ flags: '--clear', description: 'Clear the reminder' })
  parseClear(): boolean {
    return true;
  }
}
