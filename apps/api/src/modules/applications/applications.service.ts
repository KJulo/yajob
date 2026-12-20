import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import {
  canonicalJobUrlKey,
  CANONICAL_URL_NO_KEY,
  CANONICAL_URL_VERSION,
  staleCanonicalUrlConditions,
} from '../../http/index.js';

import type { Env } from '../../config/env.js';
import { hasUnsafeTextChars, trimAsciiWhitespace } from '../../text/unsafe-chars.js';

import {
  type Application,
  type ApplicationEvent,
  ApplicationEventType,
  ApplicationStatus,
  type Contact,
  isDatabaseContention,
  isPrismaOrDriverError,
  DatabaseBusyError,
  Prisma,
  PrismaService,
} from '../../database/index.js';
import {
  DuplicateApplicationError,
  ApplicationJobOfferConflictError,
  ApplicationNotFoundError,
  ContactNotFoundError,
  FollowUpOnFinalApplicationError,
  InvalidApplicationInputError,
  InvalidStatusTransitionError,
  JobOfferNotFoundError,
} from './application.errors.js';
import { ALLOWED_TRANSITIONS, canTransition } from './transitions.js';

const FINAL_STATUSES = Object.values(ApplicationStatus).filter(
  (status) => ALLOWED_TRANSITIONS[status].length === 0,
);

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

export interface LinkByUrlOffer {
  readonly id: string;
  readonly url: string;
  readonly title: string;
  readonly company: string;
  readonly source: string;
}

export interface LinkByUrlResult {
  readonly applicationId: string;
  readonly offer?: LinkByUrlOffer;
  readonly outcome:
    'linked' | 'application-changed' | 'offer-taken' | 'offer-missing' | 'no-offer' | 'error';
  readonly error?: unknown;
}

export interface ApplyInput {
  readonly url: string;
  readonly offer?: LinkJobOfferInput;
  readonly offers?: readonly LinkJobOfferInput[];
  readonly status: InitialApplicationStatus;
  readonly note?: string | null;
}
export type ApplyResult =
  | {
      kind: 'created';
      application: Application;
      offerOwner?: { id: string; status: ApplicationStatus };
    }
  | {
      kind: 'linked';
      application: Application;
      statusChange?: { from: ApplicationStatus; to: ApplicationStatus };
      statusKept?: ApplicationStatus;
    };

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

export interface UpdateContactInput {
  readonly name?: string;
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

// Longer than the SQLite busy timeout (5 s, better-sqlite3's default) that the write-first
// statement may wait for, so a transaction queued behind a scrape is not cut short by Prisma.
const TRANSACTION_OPTIONS = { maxWait: 10_000, timeout: 15_000 } as const;

/** Newest event first: the reverse of `EVENT_ORDER`. */
const EVENT_ORDER_DESC = [
  { createdAt: 'desc' },
  { id: 'desc' },
] satisfies Prisma.ApplicationEventOrderByWithRelationInput[];

/** Oldest event first. `createdAt` follows commit order (see `nextEventTime`); id breaks ties. */
const EVENT_ORDER = [
  { createdAt: 'asc' },
  { id: 'asc' },
] satisfies Prisma.ApplicationEventOrderByWithRelationInput[];

/**
 * Only ASCII whitespace (tab, line feed, vertical tab, form feed, carriage return, space) counts as
 * blank; other code points are left to the CLI's sanitizing.
 */
// eslint-disable-next-line no-control-regex -- the ASCII whitespace range, tab to carriage return.
const BLANK = /^[\x09-\x0d\x20]*$/;

/** Normalizes line endings and ASCII edges, rejecting blank or unsafe notes except LF and TAB. */
function normalizeNote(value: string | null | undefined): string | null {
  if (value == null) return null;
  const note = trimAsciiWhitespace(value.replace(/\r\n?/g, '\n'));
  if (note.trim() === '')
    throw new InvalidApplicationInputError('note', 'The note cannot be empty.');
  if (hasUnsafeTextChars(note.replace(/[\n\t]/g, '')))
    throw new InvalidApplicationInputError(
      'note',
      'The note cannot contain invisible or control characters.',
    );
  return note;
}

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

/** Trims ASCII edges and rejects empty or unsafe control/invisible text on required contact fields. */
function normalizeRequiredContactField(field: string, value: string): string {
  const trimmed = trimAsciiWhitespace(requireText(field, value));
  if (hasUnsafeTextChars(trimmed))
    throw new InvalidApplicationInputError(
      field,
      `The ${field} cannot contain invisible or control characters.`,
    );
  if (trimmed.trim() === '')
    throw new InvalidApplicationInputError(field, `The ${field} cannot be empty.`);
  return trimmed;
}

/** Trims ASCII edges, maps blank/missing to `null`, and rejects unsafe control/invisible text. */
function normalizeOptionalContactField(
  field: string,
  value: string | null | undefined,
): string | null {
  const raw = optionalText(value);
  if (raw === null) return null;
  const trimmed = trimAsciiWhitespace(raw);
  if (hasUnsafeTextChars(trimmed))
    throw new InvalidApplicationInputError(
      field,
      `The ${field} cannot contain invisible or control characters.`,
    );
  return trimmed.trim() === '' ? null : trimmed;
}

function isKnownError(error: unknown, code: string): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === code;
}

/** The columns a unique constraint violation names, from Prisma's `target` or the driver adapter. */
function uniqueFields(error: Prisma.PrismaClientKnownRequestError): string[] {
  const meta = error.meta as
    | {
        target?: unknown;
        driverAdapterError?: { cause?: { constraint?: { fields?: unknown } } };
      }
    | undefined;
  const fields = meta?.target ?? meta?.driverAdapterError?.cause?.constraint?.fields;
  if (typeof fields === 'string') return [fields];
  return Array.isArray(fields) ? fields.filter((f): f is string => typeof f === 'string') : [];
}

/**
 * Maps the database errors of an `Application` write that sets `jobOfferId`: the unique index on
 * it (`offer-taken`) and its foreign key, the only one on `Application` (`JobOfferNotFoundError`).
 * Anything else is returned unchanged.
 */
function jobOfferError(error: unknown, jobOfferId: string): unknown {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return error;
  if (error.code === 'P2002' && uniqueFields(error).includes('jobOfferId')) {
    return new ApplicationJobOfferConflictError('offer-taken', jobOfferId);
  }
  const model = (error.meta as { modelName?: unknown } | undefined)?.modelName;
  if (error.code === 'P2003' && model === 'Application') {
    return new JobOfferNotFoundError(jobOfferId);
  }
  return error;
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
 * `updatedAt` is the application's last activity. Busy failures surface as DatabaseBusyError
 * and are not retried.
 */
@Injectable()
export class ApplicationsService {
  private readonly followUpDays: number;

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService<Env, true>,
  ) {
    this.followUpDays = config.get('FOLLOW_UP_DAYS', { infer: true });
  }

  private followUpFor(
    status: ApplicationStatus,
    now: Date,
    current?: Date | null,
    preserveCleared = false,
  ): Date | null {
    if (FINAL_STATUSES.includes(status) || (preserveCleared && current === null)) return null;
    const next = new Date(now.getTime() + this.followUpDays * 86_400_000);
    return current != null && current > next ? current : next;
  }

  async apply(input: ApplyInput): Promise<ApplyResult> {
    return this.busyAware(async () => {
      const note = normalizeNote(input.note);
      const url = requireText('url', input.url);
      const status = input.status;
      if (!INITIAL_STATUSES.includes(status))
        throw new InvalidApplicationInputError(
          'status',
          `A new application starts as "saved" or "applied", not "${status}".`,
        );
      const offers = input.offers ?? (input.offer ? [input.offer] : []);
      for (const offer of offers) requireText('job offer id', offer.jobOfferId);
      return this.prisma.$transaction(async (tx) => {
        await tx.application.updateMany({ where: { id: '' }, data: { updatedAt: new Date(0) } });
        await this.repairCanonicalUrlsInTx(tx);
        const key = canonicalJobUrlKey(url);
        const owners = await tx.application.findMany({
          where: { jobOfferId: { in: offers.map((offer) => offer.jobOfferId) } },
        });
        const ownerFor = (id: string) => owners.find((owner) => owner.jobOfferId === id);
        for (const item of offers) {
          const owner = ownerFor(item.jobOfferId);
          if (owner && !FINAL_STATUSES.includes(owner.status))
            throw new DuplicateApplicationError('offer', owner.id, item.jobOfferId);
        }
        const offer = offers.find((item) => !ownerFor(item.jobOfferId));
        const owner = offer ? undefined : offers[0] ? ownerFor(offers[0].jobOfferId) : undefined;
        const stale =
          key === null
            ? null
            : await tx.application.findFirst({
                where: {
                  status: { notIn: FINAL_STATUSES },
                  OR: staleCanonicalUrlConditions(),
                },
                select: { id: true },
              });
        const candidates = await tx.application.findMany({
          where: {
            ...(key === null
              ? { url }
              : stale === null
                ? { canonicalUrl: key }
                : {
                    OR: [{ canonicalUrl: key }, ...staleCanonicalUrlConditions()],
                  }),
            status: { notIn: FINAL_STATUSES },
          },
          select: {
            id: true,
            url: true,
            canonicalUrl: true,
            jobOfferId: true,
            status: true,
            createdAt: true,
          },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        });
        const sameUrl =
          key === null
            ? candidates
            : candidates.filter(
                (row) => row.canonicalUrl === key || canonicalJobUrlKey(row.url) === key,
              );
        const unlinked =
          offer && !owner ? sameUrl.find((row) => row.jobOfferId === null) : undefined;
        if (offer && unlinked) {
          let application = await this.linkJobOfferInTx(tx, unlinked.id, offer, offer.jobOfferId);
          let statusChange: { from: ApplicationStatus; to: ApplicationStatus } | undefined;
          let statusKept: ApplicationStatus | undefined;
          if (application.status !== status) {
            if (canTransition(application.status, status)) {
              const changed = await this.changeStatusInTx(tx, application.id, status, null);
              application = changed.application;
              statusChange = { from: changed.previousStatus, to: status };
            } else statusKept = application.status;
          }
          if (note !== null) {
            await this.addNoteInTx(tx, application.id, note);
            application = await tx.application.findUniqueOrThrow({ where: { id: application.id } });
          }
          return {
            kind: 'linked',
            application,
            ...(statusChange && { statusChange }),
            ...(statusKept && { statusKept }),
          };
        }
        if (sameUrl[0]) throw new DuplicateApplicationError('url', sameUrl[0].id);
        const jobOfferId = offer && !owner ? offer.jobOfferId : null;
        const application = await this.createInTx(
          tx,
          { ...input, ...(offer ?? offers[0]) },
          url,
          status,
          jobOfferId,
          note,
        );
        return {
          kind: 'created',
          application,
          ...(owner && { offerOwner: { id: owner.id, status: owner.status } }),
        };
      }, TRANSACTION_OPTIONS);
    });
  }

  private async repairCanonicalUrlsInTx(tx: Prisma.TransactionClient): Promise<void> {
    const rows = await tx.application.findMany({
      where: {
        OR: staleCanonicalUrlConditions(),
      },
      select: { id: true, url: true, updatedAt: true },
      // No ORDER BY: without planner statistics an id order makes SQLite scan the primary key.
      take: 100,
    });
    for (const row of rows) {
      await tx.application.update({
        where: { id: row.id },
        data: {
          canonicalUrl: canonicalJobUrlKey(row.url) ?? CANONICAL_URL_NO_KEY,
          updatedAt: row.updatedAt,
        },
      });
    }
  }

  /**
   * Compute stale keys in memory, including rows beyond the bounded repair batch, without activity.
   * Only the oldest unlinked application (createdAt, then id) per key is returned, so duplicates of
   * one posting are never linked to different reposts.
   */
  async unlinkedUrlKeys(): Promise<{ id: string; canonicalUrl: string }[]> {
    return this.busyAware(async () => {
      const rows = await this.prisma.application.findMany({
        where: { jobOfferId: null, status: { notIn: FINAL_STATUSES } },
        select: { id: true, url: true, canonicalUrl: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      const seen = new Set<string>();
      return rows.flatMap((row) => {
        const key = row.canonicalUrl?.startsWith(`${CANONICAL_URL_VERSION}:`)
          ? row.canonicalUrl
          : canonicalJobUrlKey(row.url);
        if (!key || key === CANONICAL_URL_NO_KEY || seen.has(key)) return [];
        seen.add(key);
        return [{ id: row.id, canonicalUrl: key }];
      });
    });
  }

  /**
   * Each candidate runs in its own transaction; errors are returned so earlier links remain visible.
   * The oldest offer of the list not owned by any application is linked; when it is deleted
   * meanwhile, the next free offer is tried in a new transaction. `offer-missing` means every offer
   * of the list is gone, `no-offer` that the list was empty.
   */
  async linkByUrl(
    candidates: readonly {
      applicationId: string;
      offer?: LinkByUrlOffer;
      offers?: readonly LinkByUrlOffer[];
    }[],
  ): Promise<LinkByUrlResult[]> {
    return this.busyAware(async () => {
      const results: LinkByUrlResult[] = [];
      for (const candidate of candidates) {
        const offers = candidate.offers ?? (candidate.offer ? [candidate.offer] : []);
        if (!offers.length) {
          results.push({ applicationId: candidate.applicationId, outcome: 'no-offer' });
          continue;
        }
        try {
          results.push({
            applicationId: candidate.applicationId,
            ...(await this.linkFirstFreeOffer(candidate.applicationId, offers)),
          });
        } catch (error) {
          if (error instanceof ApplicationNotFoundError)
            results.push({
              applicationId: candidate.applicationId,
              outcome: 'application-changed',
            });
          else
            results.push({
              applicationId: candidate.applicationId,
              outcome: 'error',
              error:
                isPrismaOrDriverError(error) && isDatabaseContention(error)
                  ? new DatabaseBusyError(error)
                  : error,
            });
        }
      }
      return results;
    });
  }

  private async linkFirstFreeOffer(
    applicationId: string,
    offers: readonly LinkByUrlOffer[],
  ): Promise<Omit<LinkByUrlResult, 'applicationId'>> {
    const missing = new Set<string>();
    const owned = await this.prisma.application.findMany({
      where: { jobOfferId: { in: offers.map((offer) => offer.id) } },
      select: { jobOfferId: true },
    });
    if (offers.every((offer) => owned.some((owner) => owner.jobOfferId === offer.id)))
      return { outcome: 'offer-taken' };
    for (;;) {
      let attempted: LinkByUrlOffer | undefined;
      try {
        return await this.prisma.$transaction(async (tx) => {
          await tx.application.updateMany({ where: { id: '' }, data: { updatedAt: new Date(0) } });
          const current = await tx.application.findUnique({ where: { id: applicationId } });
          const key =
            current &&
            (current.canonicalUrl?.startsWith(`${CANONICAL_URL_VERSION}:`)
              ? current.canonicalUrl
              : canonicalJobUrlKey(current.url));
          if (
            !current ||
            FINAL_STATUSES.includes(current.status) ||
            current.jobOfferId !== null ||
            !key ||
            key === CANONICAL_URL_NO_KEY
          )
            return { outcome: 'application-changed' as const };
          const relevant = offers.filter((offer) => canonicalJobUrlKey(offer.url) === key);
          if (!relevant.length) return { outcome: 'application-changed' as const };
          const owners = await tx.application.findMany({
            where: { jobOfferId: { in: relevant.map((offer) => offer.id) } },
            select: { jobOfferId: true },
          });
          const offer = relevant.find(
            (item) =>
              !missing.has(item.id) && !owners.some((owner) => owner.jobOfferId === item.id),
          );
          if (!offer)
            return {
              outcome: relevant.every((item) => missing.has(item.id))
                ? ('offer-missing' as const)
                : ('offer-taken' as const),
            };
          attempted = offer;
          await this.linkJobOfferInTx(
            tx,
            current.id,
            { ...offer, jobOfferId: offer.id },
            offer.id,
            { preserveFollowUp: true },
          );
          return { outcome: 'linked' as const, offer };
        }, TRANSACTION_OPTIONS);
      } catch (error) {
        if (error instanceof JobOfferNotFoundError && attempted) {
          // The failed statement rolled back the whole transaction; retry with the next offer.
          missing.add(attempted.id);
          continue;
        }
        if (error instanceof ApplicationJobOfferConflictError && error.reason === 'offer-taken')
          return { outcome: 'offer-taken' };
        throw error;
      }
    }
  }

  /** Creates an application with its `created` event, plus a `note` event when `note` is given. */
  async create(input: CreateApplicationInput): Promise<Application> {
    return this.busyAware(async () => {
      const note = normalizeNote(input.note);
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
      // An insert is a write from the first statement, so `create` follows the write-first rule.
      return this.prisma.$transaction(
        (tx) => this.createInTx(tx, input, url, status, jobOfferId, note),
        TRANSACTION_OPTIONS,
      );
    });
  }

  /**
   * Moves an application to `to` and records a `status_changed` event (with `note`, when given).
   * The status is read and validated under the write lock, so a concurrent change cannot skip
   * validation. Returns the updated application and the previous status validated under the lock.
   */
  async changeStatus(
    id: string,
    to: ApplicationStatus,
    options: { readonly note?: string | null } = {},
  ): Promise<{ application: Application; previousStatus: ApplicationStatus }> {
    return this.busyAware(async () => {
      const note = normalizeNote(options.note);
      return this.prisma.$transaction(
        (tx) => this.changeStatusInTx(tx, id, to, note),
        TRANSACTION_OPTIONS,
      );
    });
  }

  /** Records a `note` event. */
  async addNote(id: string, text: string): Promise<ApplicationEvent> {
    return this.busyAware(async () => {
      const note = normalizeNote(text);
      if (note === null)
        throw new InvalidApplicationInputError('note', 'The note cannot be empty.');
      return this.prisma.$transaction((tx) => this.addNoteInTx(tx, id, note), TRANSACTION_OPTIONS);
    });
  }

  /**
   * Links an application created without a job offer to one (once: `null` → id) and records a
   * `job_offer_linked` event. The snapshot values fill only the fields that are still `null`;
   * `url` is never replaced.
   */
  async linkJobOffer(id: string, input: LinkJobOfferInput): Promise<Application> {
    return this.busyAware(async () => {
      const jobOfferId = requireText('job offer id', input.jobOfferId);
      return this.prisma.$transaction(
        (tx) => this.linkJobOfferInTx(tx, id, input, jobOfferId),
        TRANSACTION_OPTIONS,
      );
    });
  }

  /** Adds a contact to an application. Counts as activity: it bumps `updatedAt`. */
  async addContact(id: string, input: AddContactInput): Promise<Contact> {
    return this.busyAware(async () => {
      const name = normalizeRequiredContactField('name', input.name);
      const role = normalizeOptionalContactField('role', input.role);
      const email = normalizeOptionalContactField('email', input.email);
      const linkedinUrl = normalizeOptionalContactField('linkedinUrl', input.linkedinUrl);
      return this.prisma.$transaction(async (tx) => {
        const current = await this.lock(tx, id);
        const now = await this.nextEventTime(tx, id);
        await tx.application.update({
          where: { id },
          data: {
            updatedAt: now,
            followUpAt: this.followUpFor(current.status, now, current.followUpAt, true),
          },
        });
        return tx.contact.create({
          data: {
            applicationId: id,
            name,
            role,
            email,
            linkedinUrl,
            createdAt: now,
          },
        });
      }, TRANSACTION_OPTIONS);
    });
  }

  /** Updates a contact belonging to an application. Counts as activity: it bumps `updatedAt`. */
  async updateContact(id: string, contactId: string, input: UpdateContactInput): Promise<Contact> {
    return this.busyAware(async () => {
      const data: Prisma.ContactUpdateInput = {};
      if (input.name !== undefined) data.name = normalizeRequiredContactField('name', input.name);
      if (input.role !== undefined) data.role = normalizeOptionalContactField('role', input.role);
      if (input.email !== undefined)
        data.email = normalizeOptionalContactField('email', input.email);
      if (input.linkedinUrl !== undefined)
        data.linkedinUrl = normalizeOptionalContactField('linkedinUrl', input.linkedinUrl);
      if (Object.keys(data).length === 0) {
        throw new InvalidApplicationInputError(
          'contact',
          'At least one contact field must be provided.',
        );
      }
      return this.prisma.$transaction(async (tx) => {
        const current = await this.lock(tx, id);
        const now = await this.nextEventTime(tx, id);
        await tx.application.update({
          where: { id },
          data: {
            updatedAt: now,
            followUpAt: this.followUpFor(current.status, now, current.followUpAt, true),
          },
        });
        try {
          return await tx.contact.update({
            where: { id: contactId, applicationId: id },
            data,
          });
        } catch (error) {
          if (isKnownError(error, 'P2025')) throw new ContactNotFoundError(id, contactId);
          throw error;
        }
      }, TRANSACTION_OPTIONS);
    });
  }

  /** Removes a contact belonging to an application. Counts as activity: it bumps `updatedAt`. */
  async removeContact(id: string, contactId: string): Promise<void> {
    return this.busyAware(async () => {
      await this.prisma.$transaction(async (tx) => {
        const current = await this.lock(tx, id);
        const now = await this.nextEventTime(tx, id);
        await tx.application.update({
          where: { id },
          data: {
            updatedAt: now,
            followUpAt: this.followUpFor(current.status, now, current.followUpAt, true),
          },
        });
        try {
          await tx.contact.delete({ where: { id: contactId, applicationId: id } });
        } catch (error) {
          if (isKnownError(error, 'P2025')) throw new ContactNotFoundError(id, contactId);
          throw error;
        }
      }, TRANSACTION_OPTIONS);
    });
  }

  /** Set or clear a reminder, recording activity without an event. */
  async setFollowUp(id: string, delayMs: number | null): Promise<Application> {
    return this.busyAware(async () => {
      if (delayMs !== null && (!Number.isSafeInteger(delayMs) || delayMs <= 0)) {
        throw new InvalidApplicationInputError(
          'delayMs',
          'The delay must be a positive safe integer.',
        );
      }
      return this.prisma.$transaction(async (tx) => {
        const current = await this.lock(tx, id);
        if (FINAL_STATUSES.includes(current.status))
          throw new FollowUpOnFinalApplicationError(id, current.status);
        const now = await this.nextEventTime(tx, id);
        const followUpAt = delayMs === null ? null : new Date(now.getTime() + delayMs);
        if (
          followUpAt !== null &&
          (Number.isNaN(followUpAt.getTime()) ||
            followUpAt.getTime() > Date.parse('9999-12-31T23:59:59.999Z'))
        )
          throw new InvalidApplicationInputError('delayMs', 'The follow-up date is out of range.');
        return tx.application.update({
          where: { id },
          data: {
            updatedAt: now,
            followUpAt,
          },
        });
      }, TRANSACTION_OPTIONS);
    });
  }

  /** Due reminders, earliest first. */
  async dueFollowUps(now: Date = new Date()): Promise<Application[]> {
    return this.busyAware(() =>
      this.prisma.application.findMany({
        where: { status: { notIn: FINAL_STATUSES }, followUpAt: { lte: now } },
        orderBy: [{ followUpAt: 'asc' }, { id: 'asc' }],
      }),
    );
  }

  /** The application with its events (chronological, ties by id) and contacts (oldest first). */
  async get(id: string): Promise<ApplicationWithHistory> {
    return this.busyAware(async () => {
      // One transaction, so the application, its events and its contacts come from one snapshot.
      const application = await this.prisma.$transaction(
        (tx) =>
          tx.application.findUnique({
            where: { id },
            include: {
              events: { orderBy: EVENT_ORDER },
              contacts: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
            },
          }),
        TRANSACTION_OPTIONS,
      );
      if (application === null) throw new ApplicationNotFoundError(id);
      return application;
    });
  }

  /** The application's events, chronological (ties by id). */
  async history(id: string): Promise<ApplicationEvent[]> {
    return (await this.get(id)).events;
  }

  /** Applications, most recent activity first (ties by id). */
  async list(filter: ApplicationListFilter = {}): Promise<Application[]> {
    return this.busyAware(async () => {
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
    });
  }

  private async createInTx(
    tx: Prisma.TransactionClient,
    input: CreateApplicationInput,
    url: string,
    status: InitialApplicationStatus,
    jobOfferId: string | null,
    note: string | null,
  ) {
    // A new application has no events yet, so the clock alone orders them.
    const now = new Date();
    // The note event, when there is one, comes one millisecond after the `created` event.
    const noteAt = new Date(now.getTime() + 1);
    let application: Application;
    try {
      application = await tx.application.create({
        data: {
          url,
          canonicalUrl: canonicalJobUrlKey(url) ?? CANONICAL_URL_NO_KEY,
          jobOfferId,
          title: optionalText(input.title),
          company: optionalText(input.company),
          source: optionalText(input.source),
          salaryExpectation: optionalText(input.salaryExpectation),
          status,
          appliedAt: status === ApplicationStatus.applied ? now : null,
          createdAt: now,
          updatedAt: note === null ? now : noteAt,
          followUpAt: this.followUpFor(status, note === null ? now : noteAt),
        },
      });
    } catch (error) {
      throw jobOfferId === null ? error : jobOfferError(error, jobOfferId);
    }
    await tx.applicationEvent.create({
      data: {
        applicationId: application.id,
        type: ApplicationEventType.created,
        toStatus: status,
        // Kept in the history even after the offer row is deleted (SetNull clears the column).
        jobOfferId,
        createdAt: now,
      },
    });
    if (note !== null) {
      await tx.applicationEvent.create({
        data: {
          applicationId: application.id,
          type: ApplicationEventType.note,
          note,
          createdAt: noteAt,
        },
      });
    }
    return application;
  }

  private async changeStatusInTx(
    tx: Prisma.TransactionClient,
    id: string,
    to: ApplicationStatus,
    note: string | null,
  ) {
    const current = await this.lock(tx, id);
    const from = current.status;
    if (!canTransition(from, to)) throw new InvalidStatusTransitionError(from, to);
    const now = await this.nextEventTime(tx, id);
    const updated = await tx.application.update({
      where: { id },
      data: {
        status: to,
        updatedAt: now,
        followUpAt: this.followUpFor(to, now, current.followUpAt),
        // The first time it is applied for; a later move keeps the original date.
        ...(to === ApplicationStatus.applied && current.appliedAt === null
          ? { appliedAt: now }
          : {}),
      },
    });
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
    return { application: updated, previousStatus: from };
  }

  private async addNoteInTx(tx: Prisma.TransactionClient, id: string, note: string) {
    const current = await this.lock(tx, id);
    const now = await this.nextEventTime(tx, id);
    await tx.application.update({
      where: { id },
      data: {
        updatedAt: now,
        followUpAt: this.followUpFor(current.status, now, current.followUpAt, true),
      },
    });
    return tx.applicationEvent.create({
      data: { applicationId: id, type: ApplicationEventType.note, note, createdAt: now },
    });
  }

  private async linkJobOfferInTx(
    tx: Prisma.TransactionClient,
    id: string,
    input: LinkJobOfferInput,
    jobOfferId: string,
    options: { preserveFollowUp?: boolean } = {},
  ) {
    const current = await this.lock(tx, id);
    if (current.jobOfferId !== null) {
      throw new ApplicationJobOfferConflictError(
        'already-linked',
        current.jobOfferId,
        id,
        jobOfferId,
      );
    }
    const now = await this.nextEventTime(tx, id);
    let updated: Application;
    try {
      updated = await tx.application.update({
        where: { id },
        data: {
          jobOfferId,
          title: current.title ?? optionalText(input.title),
          company: current.company ?? optionalText(input.company),
          source: current.source ?? optionalText(input.source),
          updatedAt: now,
          followUpAt: options.preserveFollowUp
            ? current.followUpAt
            : this.followUpFor(current.status, now, current.followUpAt, true),
        },
      });
    } catch (error) {
      throw jobOfferError(error, jobOfferId);
    }
    await tx.applicationEvent.create({
      data: {
        applicationId: id,
        type: ApplicationEventType.job_offer_linked,
        jobOfferId,
        createdAt: now,
      },
    });
    return updated;
  }

  private async busyAware<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof DatabaseBusyError) throw error;
      if (isPrismaOrDriverError(error) && isDatabaseContention(error))
        throw new DatabaseBusyError(error);
      throw error;
    }
  }

  /**
   * The timestamp for the next write on an application, called with the write lock held: the
   * current time, or one millisecond after the application's latest event when the clock has not
   * moved past it (same millisecond, another process's clock behind). Events then sort in commit
   * order by `createdAt` alone, and `updatedAt` never moves backwards.
   */
  private async nextEventTime(tx: Prisma.TransactionClient, id: string): Promise<Date> {
    const latest = await tx.applicationEvent.findFirst({
      where: { applicationId: id },
      orderBy: EVENT_ORDER_DESC,
      select: { createdAt: true },
    });
    const now = new Date();
    if (latest !== null && now.getTime() <= latest.createdAt.getTime()) {
      return new Date(latest.createdAt.getTime() + 1);
    }
    return now;
  }

  /**
   * Write-first rule: the first statement of a transaction that reads before writing is this
   * write on the application row. SQLite then takes the write lock up front, so a concurrent
   * writer (a scrape) makes it wait on the busy timeout instead of failing a read-to-write lock
   * upgrade with SQLITE_BUSY, and `now`, taken after it, follows commit order. Returns the row as
   * seen under the lock.
   */
  private async lock(tx: Prisma.TransactionClient, id: string): Promise<Application> {
    try {
      return await tx.application.update({ where: { id }, data: { updatedAt: new Date() } });
    } catch (error) {
      if (isKnownError(error, 'P2025')) throw new ApplicationNotFoundError(id);
      throw error;
    }
  }
}
