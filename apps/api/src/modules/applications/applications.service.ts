import { Injectable } from '@nestjs/common';

import {
  type Application,
  type ApplicationEvent,
  ApplicationEventType,
  ApplicationStatus,
  type Contact,
  Prisma,
  PrismaService,
} from '../../database/index.js';
import {
  ApplicationJobOfferConflictError,
  ApplicationNotFoundError,
  ApplicationStatusConflictError,
  InvalidApplicationInputError,
  InvalidStatusTransitionError,
  JobOfferNotFoundError,
} from './application.errors.js';
import { canTransition } from './transitions.js';

/** Statuses a new application may start in. */
export type InitialApplicationStatus =
  typeof ApplicationStatus.saved | typeof ApplicationStatus.applied;

export interface CreateApplicationInput {
  /** Where to apply. Required, even with `jobOfferId`: it is a snapshot that survives the offer. */
  readonly url: string;
  /** The stored job offer this application is for. Looked up by the caller, not by this module. */
  readonly jobOfferId?: string | null;
  readonly title?: string | null;
  readonly company?: string | null;
  /** Where the job was found, free text (a provider key, "referral"…). */
  readonly source?: string | null;
  readonly salaryExpectation?: string | null;
  /** Defaults to `saved`. `applied` also sets `appliedAt`. */
  readonly status?: InitialApplicationStatus;
  /** Written as a `note` event after the `created` event. */
  readonly note?: string | null;
}

export interface LinkJobOfferInput {
  readonly jobOfferId: string;
  /** Snapshot values from the offer; each fills the application's field only when it is `null`. */
  readonly title?: string | null;
  readonly company?: string | null;
  readonly source?: string | null;
}

export interface AddContactInput {
  readonly name: string;
  readonly role?: string | null;
  readonly email?: string | null;
  readonly linkedinUrl?: string | null;
}

export interface ApplicationListFilter {
  /** Only these statuses. Omitted or empty: every status. */
  readonly statuses?: readonly ApplicationStatus[];
  /** Only applications with activity at or after this instant. */
  readonly updatedSince?: Date;
}

/** An application with its history (chronological) and its contacts. */
export interface ApplicationWithHistory extends Application {
  readonly events: ApplicationEvent[];
  readonly contacts: Contact[];
}

const INITIAL_STATUSES: readonly ApplicationStatus[] = [
  ApplicationStatus.saved,
  ApplicationStatus.applied,
];

const EVENT_ORDER = [
  { createdAt: 'asc' },
  { id: 'asc' },
] satisfies Prisma.ApplicationEventOrderByWithRelationInput[];

/** Only ASCII whitespace counts as blank; other code points are left to the CLI's sanitizing. */
const BLANK = /^[ \t\r\n]*$/;

/** Rejects a missing, empty or blank required text. */
function requireText(field: string, value: string): string {
  if (typeof value !== 'string' || BLANK.test(value)) {
    throw new InvalidApplicationInputError(field, `The ${field} cannot be empty.`);
  }
  return value;
}

/** An optional text: blank or missing means unknown (`null`). */
function optionalText(value: string | null | undefined): string | null {
  return value === undefined || value === null || BLANK.test(value) ? null : value;
}

function isKnownError(error: unknown, code: string): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === code;
}

/**
 * Replays an application's events (in chronological order) into its status: the `created` event's
 * `toStatus`, then each `status_changed` event's `toStatus`. `null` when there is no `created` event.
 */
export function replayStatus(events: readonly ApplicationEvent[]): ApplicationStatus | null {
  let status: ApplicationStatus | null = null;
  for (const event of events) {
    if (
      (event.type === ApplicationEventType.created ||
        event.type === ApplicationEventType.status_changed) &&
      event.toStatus !== null
    ) {
      status = event.toStatus;
    }
  }
  return status;
}

/**
 * The Application Tracker: applications, their history and their contacts. It is the only code
 * that reads or writes the `Application`, `ApplicationEvent` and `Contact` tables, and it never
 * queries `JobOffer`: callers look offers up through discovery's public API and pass the snapshot.
 *
 * Every write that records an event also bumps `Application.updatedAt` in the same transaction, so
 * `updatedAt` is the application's last activity.
 */
@Injectable()
export class ApplicationsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Creates an application with its `created` event, plus a `note` event when `note` is given. */
  async create(input: CreateApplicationInput): Promise<Application> {
    const url = requireText('url', input.url);
    const status = input.status ?? ApplicationStatus.saved;
    if (!INITIAL_STATUSES.includes(status)) {
      throw new InvalidApplicationInputError(
        'status',
        `A new application starts as "saved" or "applied", not "${status}".`,
      );
    }
    const jobOfferId =
      input.jobOfferId === undefined || input.jobOfferId === null
        ? null
        : requireText('job offer id', input.jobOfferId);
    const note =
      input.note === undefined || input.note === null ? null : requireText('note', input.note);
    const now = new Date();

    try {
      return await this.prisma.$transaction(async (tx) => {
        const application = await tx.application.create({
          data: {
            url,
            jobOfferId,
            title: optionalText(input.title),
            company: optionalText(input.company),
            source: optionalText(input.source),
            salaryExpectation: optionalText(input.salaryExpectation),
            status,
            appliedAt: status === ApplicationStatus.applied ? now : null,
            createdAt: now,
            updatedAt: now,
          },
        });
        await tx.applicationEvent.create({
          data: {
            applicationId: application.id,
            type: ApplicationEventType.created,
            toStatus: status,
            createdAt: now,
          },
        });
        if (note !== null) {
          await tx.applicationEvent.create({
            data: {
              applicationId: application.id,
              type: ApplicationEventType.note,
              note,
              createdAt: now,
            },
          });
        }
        return application;
      });
    } catch (error) {
      if (jobOfferId !== null) throw this.jobOfferError(error, jobOfferId);
      throw error;
    }
  }

  /**
   * Moves an application to `to` and records a `status_changed` event (with `note`, when given).
   * The update only applies while the status is still the one validated, so a concurrent change
   * cannot skip validation: it surfaces as `ApplicationStatusConflictError` instead.
   */
  async changeStatus(
    id: string,
    to: ApplicationStatus,
    options: { readonly note?: string | null } = {},
  ): Promise<Application> {
    const note =
      options.note === undefined || options.note === null
        ? null
        : requireText('note', options.note);
    const current = await this.prisma.application.findUnique({ where: { id } });
    if (current === null) throw new ApplicationNotFoundError(id);
    const from = current.status;
    if (!canTransition(from, to)) throw new InvalidStatusTransitionError(from, to);

    const now = new Date();
    const updated = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.application.updateMany({
        where: { id, status: from },
        data: {
          status: to,
          updatedAt: now,
          // The first time it is applied for; a later move keeps the original date.
          ...(to === ApplicationStatus.applied && current.appliedAt === null
            ? { appliedAt: now }
            : {}),
        },
      });
      if (count === 0) return null;
      await tx.applicationEvent.create({
        data: {
          applicationId: id,
          type: ApplicationEventType.status_changed,
          fromStatus: from,
          toStatus: to,
          note,
          createdAt: now,
        },
      });
      return tx.application.findUniqueOrThrow({ where: { id } });
    });
    if (updated !== null) return updated;

    const reread = await this.prisma.application.findUnique({ where: { id } });
    if (reread === null) throw new ApplicationNotFoundError(id);
    throw new ApplicationStatusConflictError(id, from, reread.status);
  }

  /** Records a `note` event. */
  async addNote(id: string, text: string): Promise<ApplicationEvent> {
    const note = requireText('note', text);
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      await this.touch(tx, id, now);
      return tx.applicationEvent.create({
        data: { applicationId: id, type: ApplicationEventType.note, note, createdAt: now },
      });
    });
  }

  /**
   * Links an application created without a job offer to one (once: `null` → id) and records a
   * `job_offer_linked` event. The snapshot values fill only the fields that are still `null`;
   * `url` is never replaced.
   */
  async linkJobOffer(id: string, input: LinkJobOfferInput): Promise<Application> {
    const jobOfferId = requireText('job offer id', input.jobOfferId);
    const now = new Date();
    try {
      return await this.prisma.$transaction(async (tx) => {
        const current = await tx.application.findUnique({ where: { id } });
        if (current === null) throw new ApplicationNotFoundError(id);
        if (current.jobOfferId !== null) {
          throw new ApplicationJobOfferConflictError('already-linked', jobOfferId, id);
        }
        const { count } = await tx.application.updateMany({
          where: { id, jobOfferId: null },
          data: {
            jobOfferId,
            title: current.title ?? optionalText(input.title),
            company: current.company ?? optionalText(input.company),
            source: current.source ?? optionalText(input.source),
            updatedAt: now,
          },
        });
        if (count === 0) {
          // Linked (or deleted) by another process between the read and the update.
          const reread = await tx.application.findUnique({ where: { id } });
          if (reread === null) throw new ApplicationNotFoundError(id);
          throw new ApplicationJobOfferConflictError('already-linked', jobOfferId, id);
        }
        await tx.applicationEvent.create({
          data: {
            applicationId: id,
            type: ApplicationEventType.job_offer_linked,
            jobOfferId,
            createdAt: now,
          },
        });
        return tx.application.findUniqueOrThrow({ where: { id } });
      });
    } catch (error) {
      throw this.jobOfferError(error, jobOfferId);
    }
  }

  /** Adds a contact to an application. Counts as activity: it bumps `updatedAt`. */
  async addContact(id: string, input: AddContactInput): Promise<Contact> {
    const name = requireText('contact name', input.name);
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      await this.touch(tx, id, now);
      return tx.contact.create({
        data: {
          applicationId: id,
          name,
          role: optionalText(input.role),
          email: optionalText(input.email),
          linkedinUrl: optionalText(input.linkedinUrl),
          createdAt: now,
        },
      });
    });
  }

  /** The application with its events (chronological, ties by id) and contacts (oldest first). */
  async get(id: string): Promise<ApplicationWithHistory> {
    const application = await this.prisma.application.findUnique({
      where: { id },
      include: {
        events: { orderBy: EVENT_ORDER },
        contacts: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
      },
    });
    if (application === null) throw new ApplicationNotFoundError(id);
    return application;
  }

  /** The application's events, chronological (ties by id). */
  async history(id: string): Promise<ApplicationEvent[]> {
    return (await this.get(id)).events;
  }

  /** Applications, most recent activity first (ties by id). */
  async list(filter: ApplicationListFilter = {}): Promise<Application[]> {
    const where: Prisma.ApplicationWhereInput = {};
    if (filter.statuses !== undefined && filter.statuses.length > 0) {
      where.status = { in: [...filter.statuses] };
    }
    if (filter.updatedSince !== undefined) {
      where.updatedAt = { gte: filter.updatedSince };
    }
    return this.prisma.application.findMany({
      where,
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
    });
  }

  /** Bumps `updatedAt`, failing with `ApplicationNotFoundError` when the application is missing. */
  private async touch(tx: Prisma.TransactionClient, id: string, now: Date): Promise<void> {
    const { count } = await tx.application.updateMany({ where: { id }, data: { updatedAt: now } });
    if (count === 0) throw new ApplicationNotFoundError(id);
  }

  /** Maps the database errors of a write that sets `jobOfferId` to this module's errors. */
  private jobOfferError(error: unknown, jobOfferId: string): unknown {
    if (isKnownError(error, 'P2002')) {
      return new ApplicationJobOfferConflictError('offer-taken', jobOfferId);
    }
    if (isKnownError(error, 'P2003')) return new JobOfferNotFoundError(jobOfferId);
    return error;
  }
}
