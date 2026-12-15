import { Command, CommandRunner, Option } from 'nest-commander';

import {
  ALLOWED_TRANSITIONS,
  ApplicationJobOfferConflictError,
  ApplicationNotFoundError,
  ApplicationsService,
  ApplicationStatus,
  canTransition,
  InvalidStatusTransitionError,
  JobOfferNotFoundError,
} from '../../../modules/applications/index.js';
import { JobOfferQueryService, trimAsciiWhitespace } from '../../../modules/discovery/index.js';
import { CliError } from '../../cli-error.js';
import { CliOutput } from '../../cli-output.js';
import { formatLocalDate } from '../../format-local-date.js';
import { formatTable, sanitizeTerminalUrl } from '../../format-table.js';
import { parseDuration } from '../../parse-duration.js';
import { collectList } from '../../parse-list.js';
import { escapeTerminalText, rejectUnsafeTextChars } from '../../profile-helpers.js';

const statuses = Object.values(ApplicationStatus);
function parseStatus(value: string): ApplicationStatus {
  if (!statuses.some((status) => status === value))
    throw new CliError(
      `Invalid status "${escapeTerminalText(value)}". Use: ${statuses.join(', ')}.`,
    );
  return value as ApplicationStatus;
}
function parseNote(value: string): string {
  const note = trimAsciiWhitespace(value);
  rejectUnsafeTextChars(note, 'The note');
  if (!note) throw new CliError('The note cannot be empty.');
  return note;
}
function quoteNote(note: string): string {
  return escapeTerminalText("'" + note.replaceAll("'", "'\\''") + "'");
}
function isFinal(status: ApplicationStatus): boolean {
  return Object.hasOwn(ALLOWED_TRANSITIONS, status) && ALLOWED_TRANSITIONS[status].length === 0;
}
function hrefOf(text: string): string {
  const value = trimAsciiWhitespace(text);
  try {
    return new URL(value).href;
  } catch {
    return value;
  }
}
function applicationTarget(application: {
  jobOfferId: string | null;
  url: string;
  title: string | null;
  company: string | null;
}): string {
  if (application.jobOfferId === null) return sanitizeTerminalUrl(application.url);
  const title =
    application.title && trimAsciiWhitespace(application.title)
      ? escapeTerminalText(application.title)
      : sanitizeTerminalUrl(application.url);
  const company =
    application.company && trimAsciiWhitespace(application.company)
      ? ` at ${escapeTerminalText(application.company)}`
      : '';
  return `${title}${company}`;
}
function missingApplication(id: string): CliError {
  return new CliError(`No application with id "${escapeTerminalText(id)}".`);
}
function missingOffer(id: string): CliError {
  return new CliError(`No job offer with id "${escapeTerminalText(id)}".`);
}

@Command({
  name: 'apply',
  arguments: '<jobId|url>',
  description: 'Create an application from a job offer or URL',
})
export class ApplyCommand extends CommandRunner {
  constructor(
    private readonly applications: ApplicationsService,
    private readonly offers: JobOfferQueryService,
    private readonly output: CliOutput,
  ) {
    super();
  }
  async run(args: string[], options: { note?: string; status?: string } = {}): Promise<void> {
    const value = trimAsciiWhitespace(args[0] ?? '');
    const status = options.status ?? 'applied';
    if (status !== 'saved' && status !== 'applied')
      throw new CliError('Initial status must be saved or applied.');
    const note = options.note === undefined ? undefined : parseNote(options.note);
    let input: {
      url: string;
      jobOfferId?: string;
      title?: string;
      company?: string;
      source?: string;
    };
    let targetHref: string;
    if (value.includes('://')) {
      rejectUnsafeTextChars(value, 'The URL');
      try {
        const url = new URL(value);
        if (url.protocol !== 'http:' && url.protocol !== 'https:')
          throw new Error('Invalid protocol');
        input = { url: url.href };
        targetHref = url.href;
      } catch {
        throw new CliError('Invalid URL. Expected an HTTP or HTTPS URL.');
      }
      const offer = await this.offers.findByUrl([...new Set([value, input.url])]);
      if (offer !== null) input = { ...offer, jobOfferId: offer.id };
    } else {
      const offer = await this.offers.findById(value);
      if (offer === null)
        throw new CliError(
          `${missingOffer(value).message} To apply to a URL, include http:// or https://.`,
        );
      input = { ...offer, jobOfferId: offer.id };
      targetHref = hrefOf(offer.url);
    }
    try {
      const all = await this.applications.list();
      const sameUrl = all
        .filter((app) => !isFinal(app.status) && hrefOf(app.url) === targetHref)
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
      const existing =
        input.jobOfferId === undefined
          ? undefined
          : all.find((app) => app.jobOfferId === input.jobOfferId);
      if (input.jobOfferId !== undefined) {
        if (existing && !isFinal(existing.status))
          throw new CliError(
            `Job offer "${escapeTerminalText(input.jobOfferId)}" already has application ${escapeTerminalText(existing.id)}.`,
          );
        const unlinked = existing ? undefined : sameUrl.find((app) => app.jobOfferId === null);
        if (unlinked) {
          const offerId = input.jobOfferId;
          let application;
          try {
            application = await this.applications.linkJobOffer(unlinked.id, {
              jobOfferId: offerId,
              title: input.title ?? null,
              company: input.company ?? null,
              source: input.source ?? null,
            });
          } catch (error) {
            if (error instanceof ApplicationNotFoundError) throw missingApplication(unlinked.id);
            if (error instanceof ApplicationJobOfferConflictError) {
              if (error.reason === 'already-linked')
                throw new CliError(
                  `Application ${escapeTerminalText(unlinked.id)} was linked to another job offer meanwhile; try again.`,
                );
              throw new CliError(
                `Job offer "${escapeTerminalText(offerId)}" already has an application.`,
              );
            }
            throw error;
          }
          const id = escapeTerminalText(application.id);
          const escapedOfferId = escapeTerminalText(offerId);
          this.output.line(
            `Linked existing application ${id} to job offer ${escapedOfferId}: ${applicationTarget(application)}`,
          );
          if (status !== application.status) {
            if (canTransition(application.status, status)) {
              try {
                const updated = await this.applications.changeStatus(application.id, status);
                this.output.line(
                  `Application ${id}: ${updated.previousStatus} → ${updated.application.status}`,
                );
              } catch (error) {
                if (error instanceof ApplicationNotFoundError)
                  throw missingApplication(application.id);
                const message = escapeTerminalText(
                  error instanceof Error ? error.message : String(error),
                );
                throw new CliError(
                  `Linked application ${id} to job offer ${escapedOfferId}, but changing the status failed: ${message}. Finish with: yajob status ${id} ${status}${note === undefined ? '' : ` && yajob note ${id} -- ${quoteNote(note)}`}`,
                );
              }
            } else {
              this.output.line(
                `Application ${id} stays ${application.status}; it cannot move to ${status}.`,
              );
            }
          }
          if (note !== undefined) {
            try {
              await this.applications.addNote(application.id, note);
            } catch (error) {
              if (error instanceof ApplicationNotFoundError)
                throw missingApplication(application.id);
              const message = escapeTerminalText(
                error instanceof Error ? error.message : String(error),
              );
              throw new CliError(
                `Linked application ${id} to job offer ${escapedOfferId}, but adding the note failed: ${message}. Finish with: yajob note ${id} -- ${quoteNote(note)}`,
              );
            }
          }
          return;
        }
      }
      if (sameUrl[0])
        throw new CliError(
          `Application ${escapeTerminalText(sameUrl[0].id)} already exists for this URL.`,
        );
      const { jobOfferId, ...snapshot } = input;
      const application = await this.applications.create({
        ...snapshot,
        ...(!existing && jobOfferId !== undefined && { jobOfferId }),
        status,
        ...(note !== undefined && { note }),
      });
      this.output.line(
        `Created application ${escapeTerminalText(application.id)} (${application.status}): ${applicationTarget(application)}`,
      );
      if (existing && jobOfferId !== undefined)
        this.output.line(
          `Not linked: job offer ${escapeTerminalText(jobOfferId)} belongs to the earlier application ${escapeTerminalText(existing.id)} (${existing.status}).`,
        );
    } catch (error) {
      if (error instanceof ApplicationJobOfferConflictError)
        throw new CliError(
          `Job offer "${escapeTerminalText(error.jobOfferId)}" already has an application.`,
        );
      if (error instanceof JobOfferNotFoundError) throw missingOffer(error.jobOfferId);
      throw error;
    }
  }
  @Option({ flags: '--note <text>', description: 'Add a note to the application' }) parseNoteOption(
    value: string,
  ): string {
    return value;
  }
  @Option({
    flags: '--status <status>',
    description: 'Initial status: saved or applied (default: applied)',
  })
  parseStatusOption(value: string): string {
    return value;
  }
}

@Command({
  name: 'status',
  arguments: '<applicationId> <status>',
  description: 'Change an application status',
})
export class StatusCommand extends CommandRunner {
  constructor(
    private readonly applications: ApplicationsService,
    private readonly output: CliOutput,
  ) {
    super();
  }
  async run(args: string[], options: { note?: string } = {}): Promise<void> {
    const id = trimAsciiWhitespace(args[0] ?? '');
    const status = parseStatus(args[1] ?? '');
    const note = options.note === undefined ? undefined : parseNote(options.note);
    try {
      const updated = await this.applications.changeStatus(id, status, {
        ...(note !== undefined && { note }),
      });
      this.output.line(
        `Application ${escapeTerminalText(id)}: ${updated.previousStatus} → ${updated.application.status}`,
      );
    } catch (error) {
      if (error instanceof ApplicationNotFoundError) throw missingApplication(id);
      if (error instanceof InvalidStatusTransitionError) {
        const allowed = Object.hasOwn(ALLOWED_TRANSITIONS, error.from)
          ? ALLOWED_TRANSITIONS[error.from]
          : [];
        throw new CliError(
          `Cannot move application ${escapeTerminalText(id)} from ${error.from} to ${error.to}. Allowed next: ${allowed.join(', ') || 'none (final status)'}.`,
        );
      }
      throw error;
    }
  }
  @Option({ flags: '--note <text>', description: 'Add a note to the status change' })
  parseNoteOption(value: string): string {
    return value;
  }
}

@Command({
  name: 'note',
  arguments: '<applicationId> <text...>',
  description: 'Add a note to an application. Use -- before a note that starts with "-".',
})
export class NoteCommand extends CommandRunner {
  constructor(
    private readonly applications: ApplicationsService,
    private readonly output: CliOutput,
  ) {
    super();
  }
  async run(args: string[]): Promise<void> {
    const id = trimAsciiWhitespace(args[0] ?? '');
    const note = parseNote(args.slice(1).join(' '));
    try {
      await this.applications.addNote(id, note);
    } catch (error) {
      if (error instanceof ApplicationNotFoundError) throw missingApplication(id);
      throw error;
    }
    this.output.line(`Added note to application ${escapeTerminalText(id)}.`);
  }
}

@Command({ name: 'applications', description: 'List applications with optional filters' })
export class ApplicationsCommand extends CommandRunner {
  constructor(
    private readonly applications: ApplicationsService,
    private readonly output: CliOutput,
  ) {
    super();
  }
  async run(_args: string[], options: { status?: string[]; since?: string } = {}): Promise<void> {
    if (options.status?.length === 0) throw new CliError('At least one status is required.');
    const selected = options.status?.map(parseStatus);
    const updatedSince =
      options.since === undefined ? undefined : new Date(Date.now() - parseDuration(options.since));
    const applications = await this.applications.list({
      ...(selected !== undefined && { statuses: selected }),
      ...(updatedSince !== undefined && { updatedSince }),
    });
    if (applications.length === 0) {
      this.output.line('No applications found.');
      return;
    }
    const rows = applications.map((application) => [
      application.id,
      application.status,
      application.title ?? '-',
      application.company ?? '-',
      formatLocalDate(application.updatedAt),
      sanitizeTerminalUrl(application.url),
    ]);
    for (const line of formatTable([
      ['ID', 'STATUS', 'TITLE', 'COMPANY', 'UPDATED', 'URL'],
      ...rows,
    ]))
      this.output.line(line);
  }
  @Option({
    flags: '--status <statuses>',
    description: 'Filter by status (comma-separated or repeatable)',
  })
  parseStatusOption(value: string, previous?: string[]): string[] {
    return collectList(value, previous);
  }
  @Option({
    flags: '--since <duration>',
    description: 'Only applications updated within duration (e.g. 30m, 24h, 7d, 2w)',
  })
  parseSince(value: string): string {
    return value;
  }
}
