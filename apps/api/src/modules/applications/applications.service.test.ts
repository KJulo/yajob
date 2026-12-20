import { ConfigService } from '@nestjs/config';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestDatabase, type TestDatabase } from '../../../test/database.js';
import {
  ApplicationStatus,
  DatabaseBusyError,
  Prisma,
  type PrismaService,
} from '../../database/index.js';
import { CANONICAL_URL_NO_KEY, canonicalJobUrlKey } from '../../http/index.js';
import {
  ApplicationJobOfferConflictError,
  ApplicationNotFoundError,
  ContactNotFoundError,
  FollowUpOnFinalApplicationError,
  InvalidApplicationInputError,
  InvalidStatusTransitionError,
  DuplicateApplicationError,
  JobOfferNotFoundError,
} from './application.errors.js';
import type { Env } from '../../config/env.js';
import { ApplicationsService, replayStatus } from './applications.service.js';

const config = { get: () => 7 } as unknown as ConfigService<Env, true>;

describe('ApplicationsService', () => {
  let db: TestDatabase;
  let applications: ApplicationsService;

  beforeEach(async () => {
    db = await createTestDatabase();
    applications = new ApplicationsService(db.prisma as unknown as PrismaService, config);
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    await db.cleanup();
  });

  async function seedOffer(id: string) {
    return db.prisma.jobOffer.create({
      data: {
        id,
        source: 'getonbrd',
        externalId: `ext-${id}`,
        url: `https://example.com/jobs/${id}`,
        title: 'Software Engineer',
        company: 'Acme Corp',
      },
    });
  }

  /** Moves the clock forward so consecutive writes get distinct timestamps. */
  async function tick(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }

  it('normalizes and validates notes at every entry point before opening a transaction', async () => {
    const cases: [string, string | null][] = [
      [' \r\nHello\rWorld\tthere\n ', 'Hello\nWorld\tthere'],
      ['\u00a0', null],
      ['text\u001btext', null],
      ['text\u202etext', null],
      ['text\u2028text', null],
    ];
    for (const [index, [text, expected]] of cases.entries()) {
      for (const entry of ['apply-created', 'apply-linked', 'create', 'status', 'note']) {
        const suffix = `${entry}-${String(index)}`;
        const url = `https://example.com/${suffix}`;
        const existing = await applications.create({ url });
        const offer = entry === 'apply-linked' ? await seedOffer(suffix) : null;
        const before = await db.prisma.application.findMany({ orderBy: { id: 'asc' } });
        const events = await db.prisma.applicationEvent.count();
        const transaction = vi.spyOn(db.prisma, '$transaction');
        const act = () => {
          switch (entry) {
            case 'apply-created':
              return applications.apply({ url: `${url}-new`, status: 'saved', note: text });
            case 'apply-linked':
              return applications.apply({
                url,
                status: 'saved',
                note: text,
                offer: { jobOfferId: offer?.id ?? '' },
              });
            case 'create':
              return applications.create({ url: `${url}-new`, note: text });
            case 'status':
              return applications.changeStatus(existing.id, 'applied', { note: text });
            default:
              return applications.addNote(existing.id, text);
          }
        };
        try {
          if (expected === null) {
            await expect(act()).rejects.toMatchObject({ field: 'note' });
            expect(transaction).not.toHaveBeenCalled();
            expect(await db.prisma.application.findMany({ orderBy: { id: 'asc' } })).toEqual(
              before,
            );
            expect(await db.prisma.applicationEvent.count()).toBe(events);
          } else {
            await act();
            expect(
              await db.prisma.applicationEvent.count({ where: { note: expected } }),
            ).toBeGreaterThan(0);
          }
        } finally {
          transaction.mockRestore();
        }
      }
    }
  });

  it('accepts the last four-digit follow-up date and rejects the next millisecond', async () => {
    const row = await applications.create({ url: 'https://example.com/boundary' });
    vi.useFakeTimers();
    vi.setSystemTime(new Date('9999-12-31T23:59:59.997Z'));
    expect((await applications.setFollowUp(row.id, 2)).followUpAt?.toISOString()).toBe(
      '9999-12-31T23:59:59.999Z',
    );
    await expect(applications.setFollowUp(row.id, 3)).rejects.toMatchObject({
      field: 'delayMs',
      message: 'The follow-up date is out of range.',
    });
  });

  it('links a repost when the older offer belongs to a withdrawn application', async () => {
    const x = await seedOffer('repost-x');
    const y = await db.prisma.jobOffer.create({
      data: {
        id: 'repost-y',
        externalId: 'repost-y',
        url: x.url,
        source: 'board',
        title: 'New',
        company: 'Co',
      },
    });
    const previous = await applications.create({ url: x.url, jobOfferId: x.id });
    await applications.changeStatus(previous.id, 'withdrawn');
    const next = await applications.create({ url: x.url });
    expect(
      await applications.linkByUrl([{ applicationId: next.id, offers: [x, y] }]),
    ).toMatchObject([{ outcome: 'linked', offer: { id: y.id } }]);
    expect((await applications.get(next.id)).jobOfferId).toBe(y.id);
  });

  it('applies to the oldest free repost and respects existing offer owners', async () => {
    const x = await seedOffer('apply-x');
    const y = await db.prisma.jobOffer.create({
      data: {
        id: 'apply-y',
        externalId: 'apply-y',
        url: x.url,
        source: 'board',
        title: 'New',
        company: 'Co',
      },
    });
    const offers = [x, y].map((item) => ({ jobOfferId: item.id, title: item.title }));
    const owner = await applications.create({ url: x.url, jobOfferId: x.id });
    await expect(applications.apply({ url: x.url, offers, status: 'saved' })).rejects.toMatchObject(
      { reason: 'offer', applicationId: owner.id },
    );
    await applications.changeStatus(owner.id, 'withdrawn');
    const unlinked = await applications.create({ url: x.url });
    const linked = await applications.apply({ url: x.url, offers, status: 'saved' });
    expect(linked).toMatchObject({
      kind: 'linked',
      application: { id: unlinked.id, jobOfferId: y.id },
    });
    await applications.changeStatus(unlinked.id, 'withdrawn');
    const allTaken = await applications.apply({ url: x.url, offers, status: 'saved' });
    expect(allTaken).toMatchObject({
      kind: 'created',
      application: { jobOfferId: null },
      offerOwner: { id: owner.id, status: 'withdrawn' },
    });
  });

  it('reports a later unrelated unique error without hiding an earlier committed link', async () => {
    const first = await seedOffer('first-result');
    const second = await seedOffer('second-result');
    const app1 = await applications.create({ url: first.url });
    const app2 = await applications.create({ url: second.url });
    const error = new Prisma.PrismaClientKnownRequestError('unrelated', {
      code: 'P2002',
      clientVersion: 'test',
      meta: { target: ['other'] },
    });
    vi.spyOn(db.prisma.application, 'findMany')
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(error);
    const results = await applications.linkByUrl([
      { applicationId: app1.id, offer: first },
      { applicationId: app2.id, offer: second },
    ]);
    expect(results).toMatchObject([{ outcome: 'linked' }, { outcome: 'error', error }]);
    expect((await applications.get(app1.id)).jobOfferId).toBe(first.id);
  });

  it('skips a deleted offer and continues with other candidates', async () => {
    const missing = await seedOffer('gone');
    const present = await seedOffer('present');
    const first = await applications.create({ url: missing.url });
    const second = await applications.create({ url: present.url });
    await db.prisma.jobOffer.delete({ where: { id: missing.id } });
    const results = await applications.linkByUrl([
      { applicationId: first.id, offer: missing },
      { applicationId: second.id, offer: present },
    ]);
    expect(results.map((result) => result.outcome)).toEqual(['offer-missing', 'linked']);
  });

  it('links the next free offer when the chosen one is deleted mid-link', async () => {
    const x = await seedOffer('deleted-x');
    const y = await db.prisma.jobOffer.create({
      data: { id: 'deleted-y', externalId: 'y', url: x.url, source: 'b', title: 'Y', company: 'C' },
    });
    const z = await db.prisma.jobOffer.create({
      data: { id: 'deleted-z', externalId: 'z', url: x.url, source: 'b', title: 'Z', company: 'C' },
    });
    const app = await applications.create({ url: x.url });
    await db.prisma.jobOffer.delete({ where: { id: x.id } });
    expect(
      await applications.linkByUrl([{ applicationId: app.id, offers: [x, y, z] }]),
    ).toMatchObject([{ outcome: 'linked', offer: { id: y.id } }]);
    expect((await applications.get(app.id)).jobOfferId).toBe(y.id);
    const other = await applications.create({ url: x.url });
    await db.prisma.jobOffer.delete({ where: { id: z.id } });
    expect(
      await applications.linkByUrl([{ applicationId: other.id, offers: [x, y, z] }]),
    ).toMatchObject([{ outcome: 'offer-taken' }]);
    const last = await db.prisma.application.create({ data: { url: x.url } });
    await db.prisma.application.update({ where: { id: app.id }, data: { jobOfferId: null } });
    await db.prisma.jobOffer.delete({ where: { id: y.id } });
    expect(
      await applications.linkByUrl([{ applicationId: last.id, offers: [x, y, z] }]),
    ).toMatchObject([{ outcome: 'offer-missing' }]);
  });

  it('reports no-offer for an empty offer list', async () => {
    const app = await applications.create({ url: 'https://example.com/jobs/none' });
    expect(await applications.linkByUrl([{ applicationId: app.id, offers: [] }])).toEqual([
      { applicationId: app.id, outcome: 'no-offer' },
    ]);
    expect(await applications.linkByUrl([{ applicationId: app.id }])).toMatchObject([
      { outcome: 'no-offer' },
    ]);
  });

  it('returns only the oldest unlinked application per key', async () => {
    const url = 'https://example.com/jobs/dup';
    const key = canonicalJobUrlKey(url);
    await db.prisma.application.createMany({
      data: [
        { id: 'b', url, canonicalUrl: key, createdAt: new Date(1) },
        { id: 'a', url: `${url}/`, canonicalUrl: null, createdAt: new Date(1) },
        { id: 'c', url, canonicalUrl: key, createdAt: new Date(0) },
        { id: 'd', url: `${url}?utm_source=x`, canonicalUrl: null, createdAt: new Date(2) },
      ],
    });
    await db.prisma.application.update({ where: { id: 'c' }, data: { status: 'withdrawn' } });
    expect(await applications.unlinkedUrlKeys()).toEqual([{ id: 'a', canonicalUrl: key }]);
  });

  it('skips an application that disappears after the initial read', async () => {
    const offer = await seedOffer('vanished');
    const app = await applications.create({ url: offer.url });
    const transaction = vi
      .spyOn(db.prisma, '$transaction')
      .mockRejectedValueOnce(new ApplicationNotFoundError(app.id));
    const results = await applications.linkByUrl([{ applicationId: app.id, offer }]);
    expect(results[0]?.outcome).toBe('application-changed');
    transaction.mockRestore();
  });

  it('finds stale application keys beyond the bounded repair batch', async () => {
    const offer = await seedOffer('late-stale');
    await db.prisma.application.createMany({
      data: Array.from({ length: 110 }, (_, index) => ({
        id: `old-${String(index)}`,
        url: `https://example.com/${String(index)}`,
        canonicalUrl: null,
      })),
    });
    const app = await applications.create({ url: offer.url });
    await db.prisma.application.update({ where: { id: app.id }, data: { canonicalUrl: null } });
    expect(await applications.unlinkedUrlKeys()).toContainEqual({
      id: app.id,
      canonicalUrl: canonicalJobUrlKey(offer.url),
    });
    expect(await applications.linkByUrl([{ applicationId: app.id, offer }])).toMatchObject([
      { outcome: 'linked' },
    ]);
  });

  it('automatically links the oldest eligible application, repairs stale keys, and preserves reminders', async () => {
    const offer = await seedOffer('later');
    const first = await applications.create({ url: offer.url, title: 'Custom' });
    const second = await applications.create({ url: offer.url });
    await db.prisma.application.update({
      where: { id: first.id },
      data: { canonicalUrl: 'v0:old', createdAt: new Date(0) },
    });
    const rows = await applications.unlinkedUrlKeys();
    const links = await applications.linkByUrl(
      rows.map((row) => ({ applicationId: row.id, offer })),
    );
    expect(
      links.filter((link) => link.outcome === 'linked').map((link) => link.applicationId),
    ).toEqual([first.id]);
    const updated = await applications.get(first.id);
    expect(updated).toMatchObject({
      jobOfferId: offer.id,
      title: 'Custom',
      company: offer.company,
      source: offer.source,
      followUpAt: first.followUpAt,
    });
    expect(updated.updatedAt.getTime()).toBeGreaterThan(first.updatedAt.getTime());
    expect(updated.events.at(-1)).toMatchObject({
      type: 'job_offer_linked',
      jobOfferId: offer.id,
      createdAt: updated.updatedAt,
    });
    expect((await applications.get(second.id)).jobOfferId).toBeNull();
  });

  it.each(['saved', 'withdrawn'] as const)(
    'skips an offer owned by a %s application',
    async (status) => {
      const offer = await seedOffer('taken');
      const owner = await applications.create({ url: offer.url, jobOfferId: offer.id });
      if (status === 'withdrawn') await applications.changeStatus(owner.id, 'withdrawn');
      const candidate = await applications.create({ url: offer.url });
      expect(await applications.linkByUrl([{ applicationId: candidate.id, offer }])).toMatchObject([
        { outcome: 'offer-taken' },
      ]);
      expect(await applications.get(candidate.id)).toMatchObject({
        jobOfferId: null,
        updatedAt: candidate.updatedAt,
      });
    },
  );

  it('skips final and already linked applications without touching them', async () => {
    const offer = await seedOffer('skip');
    const final = await applications.create({ url: offer.url });
    await applications.changeStatus(final.id, 'withdrawn');
    const linked = await applications.create({ url: offer.url, jobOfferId: offer.id });
    const before = await applications.get(final.id);
    expect(
      await applications.linkByUrl([
        { applicationId: final.id, offer },
        { applicationId: linked.id, offer },
      ]),
    ).toMatchObject([{ outcome: 'offer-taken' }, { outcome: 'offer-taken' }]);
    expect(await applications.get(final.id)).toEqual(before);
    expect((await applications.get(linked.id)).updatedAt).toEqual(linked.updatedAt);
  });

  it('repairs stale keys without changing activity timestamps and deduplicates by key', async () => {
    const updatedAt = new Date('2026-01-01T00:00:00Z');
    const followUpAt = new Date('2026-02-01T00:00:00Z');
    await db.prisma.application.create({
      data: {
        id: 'old',
        url: 'https://example.test/jobs/12?utm_source=x',
        canonicalUrl: 'v0:old',
        updatedAt,
        followUpAt,
      },
    });
    await applications.apply({ url: 'https://other.test/job', status: 'saved' });
    const repaired = await db.prisma.application.findUniqueOrThrow({ where: { id: 'old' } });
    expect(repaired.canonicalUrl).toBe(canonicalJobUrlKey('https://example.test/jobs/12'));
    expect(repaired.updatedAt).toEqual(updatedAt);
    expect(repaired.followUpAt).toEqual(followUpAt);
    await expect(
      applications.apply({ url: 'https://example.test/jobs/12#apply', status: 'saved' }),
    ).rejects.toBeInstanceOf(DuplicateApplicationError);
  });

  it('transitions a v1-keyed listing filter application to v2 without false duplicates', async () => {
    const backendUrl = 'https://acme.example/careers?department=eng#backend';
    const frontendUrl = 'https://acme.example/careers?department=eng#frontend';
    // Deliberately store the old v1 key where `department` dropped the `#backend` anchor.
    await db.prisma.application.create({
      data: {
        id: 'v1-backend',
        url: backendUrl,
        canonicalUrl: 'v1:https://acme.example/careers?department=eng',
      },
    });
    const created = await applications.apply({ url: frontendUrl, status: 'saved' });
    expect(created.kind).toBe('created');
    expect(
      (await db.prisma.application.findUniqueOrThrow({ where: { id: 'v1-backend' } })).canonicalUrl,
    ).toBe(canonicalJobUrlKey(backendUrl));
    await expect(applications.apply({ url: backendUrl, status: 'saved' })).rejects.toMatchObject({
      applicationId: 'v1-backend',
    });
  });

  it('repairs non-HTTP URLs once and preserves exact matching', async () => {
    const updatedAt = new Date('2026-01-01T00:00:00Z');
    await db.prisma.application.create({
      data: { id: 'legacy', url: 'mailto:jobs@example.test', updatedAt },
    });
    await db.prisma.$executeRawUnsafe('CREATE TABLE repair_audit (id TEXT NOT NULL)');
    await db.prisma.$executeRawUnsafe(
      'CREATE TRIGGER audit_repair AFTER UPDATE OF canonicalUrl ON Application BEGIN INSERT INTO repair_audit VALUES (NEW.id); END',
    );
    await applications.apply({ url: 'https://example.test/one', status: 'saved' });
    expect(
      await db.prisma.application.findUniqueOrThrow({ where: { id: 'legacy' } }),
    ).toMatchObject({ canonicalUrl: CANONICAL_URL_NO_KEY, updatedAt });
    await applications.apply({ url: 'https://example.test/two', status: 'saved' });
    expect(
      await db.prisma.$queryRawUnsafe<{ id: string }[]>('SELECT id FROM repair_audit'),
    ).toEqual([{ id: 'legacy' }]);
    await expect(
      applications.apply({ url: 'mailto:jobs@example.test', status: 'saved' }),
    ).rejects.toBeInstanceOf(DuplicateApplicationError);
    expect((await applications.create({ url: 'mailto:other@example.test' })).canonicalUrl).toBe(
      CANONICAL_URL_NO_KEY,
    );
  });

  it('limits repair writes while finding duplicates in remaining stale rows', async () => {
    await db.prisma.application.createMany({
      data: Array.from({ length: 101 }, (_, index) => ({
        id: `legacy-${String(index).padStart(3, '0')}`,
        url: `https://example.test/jobs/${String(index)}?utm_source=x`,
      })),
    });
    await expect(
      applications.apply({ url: 'https://example.test/jobs/100#apply', status: 'saved' }),
    ).rejects.toBeInstanceOf(DuplicateApplicationError);
    await applications.apply({ url: 'https://other.test/job', status: 'saved' });
    expect(await db.prisma.application.count({ where: { canonicalUrl: null } })).toBe(1);
  });

  it('uses only the indexed key for deduplication when no applications are stale', async () => {
    const existing = await applications.create({ url: 'https://example.test/jobs/indexed' });
    const queries: Prisma.ApplicationFindManyArgs[] = [];
    const extended = db.prisma.$extends({
      query: {
        application: {
          findMany({ args, query }) {
            queries.push(args);
            return query(args);
          },
        },
      },
    });
    const service = new ApplicationsService(extended as unknown as PrismaService, config);
    await expect(
      service.apply({ url: 'https://example.test/jobs/indexed#apply', status: 'saved' }),
    ).rejects.toMatchObject({ applicationId: existing.id });
    const dedup = queries.find((args) => args.where?.status !== undefined);
    expect(dedup?.where).toMatchObject({
      canonicalUrl: canonicalJobUrlKey('https://example.test/jobs/indexed'),
    });
    expect(dedup?.where).not.toHaveProperty('OR');
  });

  it('creates separate applications for distinct route fragments', async () => {
    const first = await applications.apply({
      url: 'https://board.test/#/job/1',
      status: 'applied',
    });
    const second = await applications.apply({
      url: 'https://board.test/#/job/2',
      status: 'applied',
    });
    expect(first.kind).toBe('created');
    expect(second.kind).toBe('created');
    expect(await db.prisma.application.count()).toBe(2);
  });

  it('links, changes status and adds a note atomically in event order', async () => {
    await seedOffer('atomic');
    const original = await applications.create({
      url: 'https://example.com/jobs/atomic/?utm_x=y',
      status: 'saved',
    });
    const result = await applications.apply({
      url: 'https://example.com/jobs/atomic#x',
      offer: { jobOfferId: 'atomic', title: 'Title' },
      status: 'applied',
      note: 'hello',
    });
    expect(result).toMatchObject({
      kind: 'linked',
      application: { id: original.id, title: 'Title' },
      statusChange: { from: 'saved', to: 'applied' },
    });
    const events = await applications.history(original.id);
    expect(events.map((event) => event.type)).toEqual([
      'created',
      'job_offer_linked',
      'status_changed',
      'note',
    ]);
    expect(
      events.every(
        (event, i) =>
          i === 0 || event.createdAt.getTime() > (events[i - 1]?.createdAt.getTime() ?? Infinity),
      ),
    ).toBe(true);
  });

  it('rolls back a link on a blank note and keeps an incompatible status', async () => {
    await seedOffer('atomic');
    const app = await applications.create({
      url: 'https://example.com/jobs/atomic',
      status: 'applied',
    });
    await expect(
      applications.apply({
        url: app.url,
        offer: { jobOfferId: 'atomic' },
        status: 'saved',
        note: ' ',
      }),
    ).rejects.toBeInstanceOf(InvalidApplicationInputError);
    expect((await applications.get(app.id)).jobOfferId).toBeNull();
    const result = await applications.apply({
      url: app.url,
      offer: { jobOfferId: 'atomic' },
      status: 'saved',
    });
    expect(result).toMatchObject({ kind: 'linked', statusKept: 'applied' });
    await expect(
      applications.apply({ url: app.url, offer: { jobOfferId: 'atomic' }, status: 'applied' }),
    ).rejects.toMatchObject({ reason: 'offer', applicationId: app.id });
    await expect(applications.apply({ url: app.url, status: 'applied' })).rejects.toBeInstanceOf(
      DuplicateApplicationError,
    );
  });

  it('keeps an offer owned by a final application when creating a new one', async () => {
    await seedOffer('atomic');
    const old = await applications.create({
      url: 'https://example.com/old',
      jobOfferId: 'atomic',
      status: 'applied',
    });
    await applications.changeStatus(old.id, 'withdrawn');
    const result = await applications.apply({
      url: 'https://example.com/new',
      offer: { jobOfferId: 'atomic' },
      status: 'saved',
    });
    expect(result).toMatchObject({
      kind: 'created',
      application: { jobOfferId: null },
      offerOwner: { id: old.id, status: 'withdrawn' },
    });
  });

  it('updates reminders with activity and clears them for final statuses', async () => {
    const check = (application: { updatedAt: Date; followUpAt: Date | null }) => {
      expect(application.followUpAt?.getTime()).toBe(
        application.updatedAt.getTime() + 7 * 86_400_000,
      );
    };
    const created = await applications.create({ url: 'https://example.com', note: 'note' });
    check(created);
    check((await applications.changeStatus(created.id, ApplicationStatus.applied)).application);
    await applications.addNote(created.id, 'note');
    check(await applications.get(created.id));
    await seedOffer('reminder-offer');
    check(await applications.linkJobOffer(created.id, { jobOfferId: 'reminder-offer' }));
    const contact = await applications.addContact(created.id, { name: 'Contact' });
    check(await applications.get(created.id));
    await applications.updateContact(created.id, contact.id, { role: 'Recruiter' });
    check(await applications.get(created.id));
    await applications.removeContact(created.id, contact.id);
    check(await applications.get(created.id));
    check(
      (await applications.changeStatus(created.id, ApplicationStatus.interviewing)).application,
    );
    check((await applications.changeStatus(created.id, ApplicationStatus.offer)).application);
    expect(
      (await applications.changeStatus(created.id, ApplicationStatus.withdrawn)).application
        .followUpAt,
    ).toBeNull();
    const rejected = await applications.create({
      url: 'https://example.com/rejected',
      status: 'applied',
    });
    expect(
      (await applications.changeStatus(rejected.id, ApplicationStatus.rejected)).application
        .followUpAt,
    ).toBeNull();
    await applications.addNote(rejected.id, 'final note');
    expect((await applications.get(rejected.id)).followUpAt).toBeNull();
    const finalContact = await applications.addContact(rejected.id, { name: 'Final' });
    expect((await applications.get(rejected.id)).followUpAt).toBeNull();
    await applications.updateContact(rejected.id, finalContact.id, { role: 'HR' });
    expect((await applications.get(rejected.id)).followUpAt).toBeNull();
    await applications.removeContact(rejected.id, finalContact.id);
    expect((await applications.get(rejected.id)).followUpAt).toBeNull();
  });

  it('sets and clears reminders as activity without events and refuses final applications', async () => {
    const created = await applications.create({ url: 'https://example.com', status: 'applied' });
    const before = await applications.history(created.id);
    const updated = await applications.setFollowUp(created.id, 12345);
    expect(updated.followUpAt?.getTime()).toBe(updated.updatedAt.getTime() + 12345);
    expect(updated.updatedAt.getTime()).toBeGreaterThan(created.updatedAt.getTime());
    expect(await applications.history(created.id)).toEqual(before);
    expect((await applications.setFollowUp(created.id, null)).followUpAt).toBeNull();
    for (const invalid of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      await expect(applications.setFollowUp(created.id, invalid)).rejects.toBeInstanceOf(
        InvalidApplicationInputError,
      );
    }
    await applications.changeStatus(created.id, ApplicationStatus.rejected);
    const final = await applications.get(created.id);
    await expect(applications.setFollowUp(created.id, 1000)).rejects.toBeInstanceOf(
      FollowUpOnFinalApplicationError,
    );
    expect(await applications.get(created.id)).toEqual(final);
  });

  it('preserves a later manual reminder through status changes, notes, contacts and links', async () => {
    const app = await applications.create({ url: 'https://example.com' });
    const reminder = await applications.setFollowUp(app.id, 30 * 86_400_000);
    const expected = reminder.followUpAt;
    expect(
      (await applications.changeStatus(app.id, ApplicationStatus.applied)).application.followUpAt,
    ).toEqual(expected);
    await applications.addNote(app.id, 'note');
    expect((await applications.get(app.id)).followUpAt).toEqual(expected);
    const contact = await applications.addContact(app.id, { name: 'contact' });
    expect((await applications.get(app.id)).followUpAt).toEqual(expected);
    await applications.updateContact(app.id, contact.id, { role: 'Recruiter' });
    expect((await applications.get(app.id)).followUpAt).toEqual(expected);
    await applications.removeContact(app.id, contact.id);
    expect((await applications.get(app.id)).followUpAt).toEqual(expected);
    await seedOffer('later-reminder');
    expect(
      (await applications.linkJobOffer(app.id, { jobOfferId: 'later-reminder' })).followUpAt,
    ).toEqual(expected);
  });

  it('keeps cleared reminders through notes, contacts and links until a status change', async () => {
    const app = await applications.create({ url: 'https://example.com' });
    await applications.setFollowUp(app.id, null);
    await applications.addNote(app.id, 'note');
    expect((await applications.get(app.id)).followUpAt).toBeNull();
    const contact = await applications.addContact(app.id, { name: 'contact' });
    expect((await applications.get(app.id)).followUpAt).toBeNull();
    await applications.updateContact(app.id, contact.id, { role: 'Recruiter' });
    expect((await applications.get(app.id)).followUpAt).toBeNull();
    await applications.removeContact(app.id, contact.id);
    expect((await applications.get(app.id)).followUpAt).toBeNull();
    await seedOffer('cleared-reminder');
    expect(
      (await applications.linkJobOffer(app.id, { jobOfferId: 'cleared-reminder' })).followUpAt,
    ).toBeNull();
    const moved = (await applications.changeStatus(app.id, ApplicationStatus.applied)).application;
    expect(moved.followUpAt?.getTime()).toBe(moved.updatedAt.getTime() + 7 * 86_400_000);
  });

  it('returns only due non-final reminders ordered by date and id', async () => {
    const now = new Date('2026-01-10T00:00:00Z');
    for (const [id, date, status] of [
      ['b', '2026-01-08', 'saved'],
      ['a', '2026-01-08', 'saved'],
      ['c', '2026-01-09', 'applied'],
      ['future', '2026-01-11', 'saved'],
      ['final', '2026-01-01', 'rejected'],
    ] as const) {
      await db.prisma.application.create({
        data: { id, url: 'https://example.com', status, followUpAt: new Date(date) },
      });
    }
    await db.prisma.application.create({ data: { id: 'null', url: 'https://example.com' } });
    expect((await applications.dueFollowUps(now)).map(({ id }) => id)).toEqual(['a', 'b', 'c']);
  });

  describe('create', () => {
    it('creates a saved application with a created event', async () => {
      const created = await applications.create({ url: 'https://example.com/a' });

      expect(created).toMatchObject({
        url: 'https://example.com/a',
        jobOfferId: null,
        title: null,
        company: null,
        source: null,
        salaryExpectation: null,
        status: 'saved',
        appliedAt: null,
      });
      const { events, contacts } = await applications.get(created.id);
      expect(contacts).toEqual([]);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        type: 'created',
        fromStatus: null,
        toStatus: 'saved',
        note: null,
        jobOfferId: null,
      });
      expect(created.updatedAt).toEqual(events[0]?.createdAt);
    });

    it('creates an applied application with appliedAt and a note event', async () => {
      await seedOffer('offer-1');
      const created = await applications.create({
        url: 'https://example.com/jobs/offer-1',
        jobOfferId: 'offer-1',
        title: 'Software Engineer',
        company: 'Acme Corp',
        source: 'getonbrd',
        salaryExpectation: 'USD 4000/month',
        status: 'applied',
        note: 'Sent through the form',
      });

      expect(created).toMatchObject({
        jobOfferId: 'offer-1',
        title: 'Software Engineer',
        company: 'Acme Corp',
        source: 'getonbrd',
        salaryExpectation: 'USD 4000/month',
        status: 'applied',
      });
      expect(created.appliedAt).toEqual(created.createdAt);
      const events = await applications.history(created.id);
      expect(events.map((event) => [event.type, event.toStatus, event.note])).toEqual([
        ['created', 'applied', null],
        ['note', null, 'Sent through the form'],
      ]);
    });

    it('stores blank optional fields as null', async () => {
      const created = await applications.create({
        url: 'https://example.com/a',
        title: '',
        company: '  ',
        source: null,
      });
      expect(created).toMatchObject({ title: null, company: null, source: null });
    });

    it('rejects an empty url, an empty note and a status other than saved or applied', async () => {
      await expect(applications.create({ url: '' })).rejects.toBeInstanceOf(
        InvalidApplicationInputError,
      );
      await expect(applications.create({ url: ' \t' })).rejects.toBeInstanceOf(RangeError);
      // Form feed and vertical tab are ASCII whitespace too.
      await expect(
        applications.create({ url: String.fromCharCode(0x0b, 0x0c, 0x0d, 0x0a) }),
      ).rejects.toBeInstanceOf(InvalidApplicationInputError);
      await expect(applications.create({ url: 'https://example.com/a', note: '' })).rejects.toThrow(
        InvalidApplicationInputError,
      );
      await expect(
        applications.create({
          url: 'https://example.com/a',
          status: 'interviewing' as 'applied',
        }),
      ).rejects.toMatchObject({ name: 'InvalidApplicationInputError', field: 'status' });
      expect(await db.prisma.application.count()).toBe(0);
    });

    it('keeps Unicode invisibles in the url (sanitizing is the CLI’s job)', async () => {
      const created = await applications.create({ url: '​https://example.com/a' });
      expect(created.url).toBe('​https://example.com/a');
    });

    it('rejects an unknown job offer with a typed error and writes nothing', async () => {
      await expect(
        applications.create({ url: 'https://example.com/a', jobOfferId: 'missing' }),
      ).rejects.toMatchObject({ name: 'JobOfferNotFoundError', jobOfferId: 'missing' });
      expect(await db.prisma.application.count()).toBe(0);
      expect(await db.prisma.applicationEvent.count()).toBe(0);
    });

    it('rejects a job offer already linked to another application', async () => {
      await seedOffer('offer-1');
      await applications.create({ url: 'https://example.com/a', jobOfferId: 'offer-1' });

      const second = applications.create({ url: 'https://example.com/b', jobOfferId: 'offer-1' });
      await expect(second).rejects.toBeInstanceOf(ApplicationJobOfferConflictError);
      await expect(second).rejects.toMatchObject({ reason: 'offer-taken' });
      expect(await db.prisma.application.count()).toBe(1);
      expect(await db.prisma.applicationEvent.count()).toBe(1);
    });
  });

  describe('changeStatus', () => {
    it('moves forward, records the change and sets appliedAt once', async () => {
      const { id } = await applications.create({ url: 'https://example.com/a' });
      await tick();

      const applied = await applications.changeStatus(id, 'applied', { note: 'Via referral' });
      expect(applied.previousStatus).toBe('saved');
      expect(applied.application.status).toBe('applied');
      expect(applied.application.appliedAt).not.toBeNull();
      expect(applied.application.updatedAt).toEqual(applied.application.appliedAt);
      await tick();

      const interviewing = await applications.changeStatus(id, 'interviewing');
      expect(interviewing.previousStatus).toBe('applied');
      expect(interviewing.application.appliedAt).toEqual(applied.application.appliedAt);
      expect(interviewing.application.updatedAt.getTime()).toBeGreaterThan(
        applied.application.updatedAt.getTime(),
      );

      const events = await applications.history(id);
      expect(
        events.map((event) => [event.type, event.fromStatus, event.toStatus, event.note]),
      ).toEqual([
        ['created', null, 'saved', null],
        ['status_changed', 'saved', 'applied', 'Via referral'],
        ['status_changed', 'applied', 'interviewing', null],
      ]);
    });

    it('keeps the appliedAt of an application created as applied', async () => {
      const created = await applications.create({
        url: 'https://example.com/a',
        status: 'applied',
      });
      await tick();
      const offer = await applications.changeStatus(created.id, 'interviewing');
      expect(offer.previousStatus).toBe('applied');
      expect(offer.application.appliedAt).toEqual(created.appliedAt);
    });

    it('rejects a transition outside the table and writes nothing', async () => {
      const { id } = await applications.create({ url: 'https://example.com/a' });

      for (const to of ['saved', 'interviewing', 'offer', 'rejected'] as const) {
        const attempt = applications.changeStatus(id, to);
        await expect(attempt).rejects.toBeInstanceOf(InvalidStatusTransitionError);
        await expect(attempt).rejects.toMatchObject({ from: 'saved', to });
      }
      await applications.changeStatus(id, 'withdrawn');
      await expect(applications.changeStatus(id, 'applied')).rejects.toMatchObject({
        from: 'withdrawn',
        to: 'applied',
      });

      expect(await db.prisma.applicationEvent.count({ where: { applicationId: id } })).toBe(2);
    });

    it('rejects an unknown application and an empty note', async () => {
      await expect(applications.changeStatus('missing', 'applied')).rejects.toBeInstanceOf(
        ApplicationNotFoundError,
      );
      const { id } = await applications.create({ url: 'https://example.com/a' });
      await expect(applications.changeStatus(id, 'applied', { note: '' })).rejects.toBeInstanceOf(
        InvalidApplicationInputError,
      );
      expect((await applications.get(id)).status).toBe('saved');
    });

    it('validates against the status another process committed', async () => {
      const { id } = await applications.create({ url: 'https://example.com/a' });
      // Another writer (outside the service) withdraws it first.
      await db.prisma.application.update({ where: { id }, data: { status: 'withdrawn' } });

      const attempt = applications.changeStatus(id, 'applied');
      await expect(attempt).rejects.toBeInstanceOf(InvalidStatusTransitionError);
      await expect(attempt).rejects.toMatchObject({ from: 'withdrawn', to: 'applied' });
      const stored = await db.prisma.application.findUniqueOrThrow({ where: { id } });
      expect(stored).toMatchObject({ status: 'withdrawn', appliedAt: null });
      expect(await db.prisma.applicationEvent.count({ where: { applicationId: id } })).toBe(1);
    });

    it('validates each of two concurrent changes against the status the other committed', async () => {
      const { id } = await applications.create({ url: 'https://example.com/a' });

      const results = await Promise.allSettled([
        applications.changeStatus(id, 'applied'),
        applications.changeStatus(id, 'applied'),
      ]);

      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      const [rejected] = results.filter((result) => result.status === 'rejected');
      expect(rejected?.reason).toBeInstanceOf(InvalidStatusTransitionError);
      const { status, events } = await applications.get(id);
      expect(events.filter((event) => event.type === 'status_changed')).toHaveLength(1);
      expect(replayStatus(events)).toBe(status);
    });
  });

  describe('addNote', () => {
    it('records a note event and bumps updatedAt', async () => {
      const created = await applications.create({ url: 'https://example.com/a' });
      await tick();

      const event = await applications.addNote(created.id, 'Call on Monday');

      expect(event).toMatchObject({
        type: 'note',
        note: 'Call on Monday',
        applicationId: created.id,
      });
      const stored = await applications.get(created.id);
      expect(stored.updatedAt).toEqual(event.createdAt);
      expect(stored.updatedAt.getTime()).toBeGreaterThan(created.updatedAt.getTime());
    });

    it('rejects an empty note and an unknown application', async () => {
      const { id } = await applications.create({ url: 'https://example.com/a' });
      await expect(applications.addNote(id, '')).rejects.toBeInstanceOf(
        InvalidApplicationInputError,
      );
      await expect(applications.addNote('missing', 'text')).rejects.toBeInstanceOf(
        ApplicationNotFoundError,
      );
      expect(await db.prisma.applicationEvent.count()).toBe(1);
    });
  });

  describe('linkJobOffer', () => {
    it('links a bare-URL application once, filling only the missing snapshot fields', async () => {
      await seedOffer('offer-1');
      const created = await applications.create({
        url: 'https://example.com/a',
        title: 'My own title',
      });
      await tick();

      const linked = await applications.linkJobOffer(created.id, {
        jobOfferId: 'offer-1',
        title: 'Software Engineer',
        company: 'Acme Corp',
        source: 'getonbrd',
      });

      expect(linked).toMatchObject({
        jobOfferId: 'offer-1',
        url: 'https://example.com/a',
        title: 'My own title',
        company: 'Acme Corp',
        source: 'getonbrd',
      });
      const events = await applications.history(created.id);
      expect(events.at(-1)).toMatchObject({ type: 'job_offer_linked', jobOfferId: 'offer-1' });
      expect(linked.updatedAt).toEqual(events.at(-1)?.createdAt);
    });

    it('rejects relinking an application, to another offer or the same one', async () => {
      await seedOffer('offer-1');
      await seedOffer('offer-2');
      const { id } = await applications.create({
        url: 'https://example.com/a',
        jobOfferId: 'offer-1',
      });

      for (const jobOfferId of ['offer-2', 'offer-1']) {
        const attempt = applications.linkJobOffer(id, { jobOfferId });
        await expect(attempt).rejects.toBeInstanceOf(ApplicationJobOfferConflictError);
        await expect(attempt).rejects.toMatchObject({
          reason: 'already-linked',
          jobOfferId: 'offer-1',
          requestedJobOfferId: jobOfferId,
        });
      }
      expect((await applications.get(id)).jobOfferId).toBe('offer-1');
      expect(await db.prisma.applicationEvent.count({ where: { applicationId: id } })).toBe(1);
    });

    it('rejects an offer already linked to another application', async () => {
      await seedOffer('offer-1');
      await applications.create({ url: 'https://example.com/a', jobOfferId: 'offer-1' });
      const { id } = await applications.create({ url: 'https://example.com/b' });

      const attempt = applications.linkJobOffer(id, { jobOfferId: 'offer-1' });
      await expect(attempt).rejects.toBeInstanceOf(ApplicationJobOfferConflictError);
      await expect(attempt).rejects.toMatchObject({ reason: 'offer-taken' });
      expect((await applications.get(id)).jobOfferId).toBeNull();
    });

    it('rejects an unknown offer, an unknown application and an empty id', async () => {
      const { id } = await applications.create({ url: 'https://example.com/a' });
      await expect(applications.linkJobOffer(id, { jobOfferId: 'missing' })).rejects.toBeInstanceOf(
        JobOfferNotFoundError,
      );
      await seedOffer('offer-1');
      await expect(
        applications.linkJobOffer('missing', { jobOfferId: 'offer-1' }),
      ).rejects.toBeInstanceOf(ApplicationNotFoundError);
      await expect(applications.linkJobOffer(id, { jobOfferId: '' })).rejects.toBeInstanceOf(
        InvalidApplicationInputError,
      );
      expect(await applications.history(id)).toHaveLength(1);
    });
  });

  describe('addContact', () => {
    it('adds contacts to one application and bumps updatedAt', async () => {
      const created = await applications.create({ url: 'https://example.com/a' });
      await tick();

      const contact = await applications.addContact(created.id, {
        name: 'Ana Pérez',
        role: 'Tech recruiter',
        email: 'ana@example.com',
        linkedinUrl: 'https://www.linkedin.com/in/ana',
      });
      await applications.addContact(created.id, { name: 'Bruno' });

      expect(contact).toMatchObject({ applicationId: created.id, role: 'Tech recruiter' });
      const stored = await applications.get(created.id);
      expect(stored.contacts.map((c) => [c.name, c.role])).toEqual([
        ['Ana Pérez', 'Tech recruiter'],
        ['Bruno', null],
      ]);
      expect(stored.updatedAt.getTime()).toBeGreaterThan(created.updatedAt.getTime());
    });

    it('rejects an empty name, unsafe characters in any field, and an unknown application', async () => {
      const { id } = await applications.create({ url: 'https://example.com/a' });
      await expect(applications.addContact(id, { name: '' })).rejects.toMatchObject({
        name: 'InvalidApplicationInputError',
        field: 'name',
      });
      await expect(applications.addContact(id, { name: 'Ana\u001b[31m' })).rejects.toMatchObject({
        name: 'InvalidApplicationInputError',
        field: 'name',
      });
      await expect(
        applications.addContact(id, { name: 'Ana', role: 'Tech\u200bRecruiter' }),
      ).rejects.toMatchObject({ name: 'InvalidApplicationInputError', field: 'role' });
      await expect(
        applications.addContact(id, { name: 'Ana', email: 'ana\u0007@example.com' }),
      ).rejects.toMatchObject({ name: 'InvalidApplicationInputError', field: 'email' });
      await expect(
        applications.addContact(id, { name: 'Ana', linkedinUrl: 'https://linkedin.com/\u202eana' }),
      ).rejects.toMatchObject({ name: 'InvalidApplicationInputError', field: 'linkedinUrl' });
      await expect(applications.addContact('missing', { name: 'Ana' })).rejects.toBeInstanceOf(
        ApplicationNotFoundError,
      );
      expect(await db.prisma.contact.count()).toBe(0);
    });
  });

  describe('updateContact', () => {
    it('updates provided fields, clears optional fields with null or blank, and bumps updatedAt', async () => {
      const created = await applications.create({ url: 'https://example.com/a' });
      const contact = await applications.addContact(created.id, {
        name: 'Ana Pérez',
        role: 'Tech recruiter',
        email: 'ana@example.com',
        linkedinUrl: 'https://www.linkedin.com/in/ana',
      });
      const before = await applications.get(created.id);
      await tick();

      const updated = await applications.updateContact(created.id, contact.id, {
        name: 'Ana M. Pérez',
        role: null,
        email: '   ',
      });

      expect(updated).toMatchObject({
        id: contact.id,
        applicationId: created.id,
        name: 'Ana M. Pérez',
        role: null,
        email: null,
        linkedinUrl: 'https://www.linkedin.com/in/ana',
      });
      const stored = await applications.get(created.id);
      expect(stored.updatedAt.getTime()).toBeGreaterThan(before.updatedAt.getTime());
      expect(stored.events).toEqual(before.events);
    });

    it('rejects empty input, empty or blank name, unknown application, and unknown or foreign contact', async () => {
      const appA = await applications.create({ url: 'https://example.com/a' });
      const appB = await applications.create({ url: 'https://example.com/b' });
      const contactA = await applications.addContact(appA.id, { name: 'Ana', role: 'HR' });
      const contactB = await applications.addContact(appB.id, { name: 'Bruno', role: 'Lead' });
      const beforeA = await applications.get(appA.id);
      const beforeB = await applications.get(appB.id);

      await expect(applications.updateContact(appA.id, contactA.id, {})).rejects.toBeInstanceOf(
        InvalidApplicationInputError,
      );
      for (const name of ['', '   ', '\t\n']) {
        await expect(
          applications.updateContact(appA.id, contactA.id, { name }),
        ).rejects.toBeInstanceOf(InvalidApplicationInputError);
      }
      for (const [field, input] of [
        ['name', { name: 'Ana\u001b[31m' }],
        ['role', { role: 'Tech\u200bRecruiter' }],
        ['email', { email: 'ana\u0007@example.com' }],
        ['linkedinUrl', { linkedinUrl: 'https://linkedin.com/\u202eana' }],
      ] as const) {
        await expect(applications.updateContact(appA.id, contactA.id, input)).rejects.toMatchObject(
          {
            name: 'InvalidApplicationInputError',
            field,
          },
        );
      }
      await expect(
        applications.updateContact('missing', contactA.id, { name: 'New' }),
      ).rejects.toBeInstanceOf(ApplicationNotFoundError);
      await expect(
        applications.updateContact(appA.id, 'missing', { name: 'New' }),
      ).rejects.toBeInstanceOf(ContactNotFoundError);
      await expect(
        applications.updateContact(appA.id, contactB.id, { name: 'Hijack' }),
      ).rejects.toBeInstanceOf(ContactNotFoundError);

      expect(await applications.get(appA.id)).toEqual(beforeA);
      expect(await applications.get(appB.id)).toEqual(beforeB);
    });
  });

  describe('removeContact', () => {
    it('removes a contact belonging to the application and bumps updatedAt', async () => {
      const created = await applications.create({ url: 'https://example.com/a' });
      const first = await applications.addContact(created.id, { name: 'Ana' });
      const second = await applications.addContact(created.id, { name: 'Bruno' });
      const before = await applications.get(created.id);
      await tick();

      await applications.removeContact(created.id, first.id);

      const stored = await applications.get(created.id);
      expect(stored.contacts.map((c) => c.id)).toEqual([second.id]);
      expect(stored.updatedAt.getTime()).toBeGreaterThan(before.updatedAt.getTime());
      expect(stored.events).toEqual(before.events);
    });

    it('rejects unknown application and unknown or foreign contact without mutating state', async () => {
      const appA = await applications.create({ url: 'https://example.com/a' });
      const appB = await applications.create({ url: 'https://example.com/b' });
      const contactB = await applications.addContact(appB.id, { name: 'Bruno' });
      const beforeA = await applications.get(appA.id);
      const beforeB = await applications.get(appB.id);

      await expect(applications.removeContact('missing', contactB.id)).rejects.toBeInstanceOf(
        ApplicationNotFoundError,
      );
      await expect(applications.removeContact(appA.id, 'missing')).rejects.toBeInstanceOf(
        ContactNotFoundError,
      );
      await expect(applications.removeContact(appA.id, contactB.id)).rejects.toBeInstanceOf(
        ContactNotFoundError,
      );

      expect(await applications.get(appA.id)).toEqual(beforeA);
      expect(await applications.get(appB.id)).toEqual(beforeB);
    });
  });

  describe('get and list', () => {
    it('get rejects an unknown application', async () => {
      await expect(applications.get('missing')).rejects.toBeInstanceOf(ApplicationNotFoundError);
      await expect(applications.history('missing')).rejects.toBeInstanceOf(
        ApplicationNotFoundError,
      );
    });

    it('lists by last activity, filtered by status and activity date', async () => {
      const a = await applications.create({ url: 'https://example.com/a' });
      await tick();
      const b = await applications.create({ url: 'https://example.com/b', status: 'applied' });
      await tick();
      const since = new Date();
      await tick();
      await applications.addNote(a.id, 'Still interested');

      expect((await applications.list()).map((app) => app.id)).toEqual([a.id, b.id]);
      expect((await applications.list({ statuses: [] })).map((app) => app.id)).toEqual([
        a.id,
        b.id,
      ]);
      expect((await applications.list({ statuses: ['applied'] })).map((app) => app.id)).toEqual([
        b.id,
      ]);
      expect((await applications.list({ updatedSince: since })).map((app) => app.id)).toEqual([
        a.id,
      ]);
      expect(await applications.list({ statuses: ['offer'] })).toEqual([]);
    });

    it('writes the note of a create one millisecond after the created event', async () => {
      const { id } = await applications.create({ url: 'https://example.com/a', note: 'first' });
      const stored = await applications.get(id);
      expect(stored.events.map((event) => event.type)).toEqual(['created', 'note']);
      const [created, note] = stored.events.map((event) => event.createdAt.getTime());
      expect(note).toBe((created ?? 0) + 1);
      expect(stored.updatedAt.getTime()).toBe(note);
    });

    it('orders events in commit order when the clock does not move', async () => {
      await seedOffer('offer-1');
      // Only `Date` is faked, and only in this test: every write sees the same clock value.
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        vi.setSystemTime(new Date('2026-12-14T12:00:00.000Z'));
        const { id } = await applications.create({ url: 'https://example.com/a', note: 'n1' });
        await applications.changeStatus(id, 'applied');
        await applications.linkJobOffer(id, { jobOfferId: 'offer-1' });
        await applications.addNote(id, 'n2');
        await applications.changeStatus(id, 'interviewing');
        await applications.changeStatus(id, 'rejected');
        await applications.addContact(id, { name: 'Ana' });

        const stored = await applications.get(id);
        expect(stored.events.map((event) => [event.type, event.toStatus])).toEqual([
          ['created', 'saved'],
          ['note', null],
          ['status_changed', 'applied'],
          ['job_offer_linked', null],
          ['note', null],
          ['status_changed', 'interviewing'],
          ['status_changed', 'rejected'],
        ]);
        const times = stored.events.map((event) => event.createdAt.getTime());
        expect(new Set(times).size).toBe(times.length);
        expect(times).toEqual([...times].sort((x, y) => x - y));
        expect(stored.updatedAt.getTime()).toBeGreaterThan(times.at(-1) ?? 0);
        expect(replayStatus(stored.events)).toBe(stored.status);
        expect(stored.status).toBe('rejected');
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('write-first transactions', () => {
    it('stores event timestamps that never decrease in commit order', async () => {
      await seedOffer('offer-1');
      const { id } = await applications.create({ url: 'https://example.com/a' });
      // Started together, so their transactions queue for the write lock.
      await Promise.allSettled([
        applications.changeStatus(id, 'applied'),
        applications.addNote(id, 'one'),
        applications.linkJobOffer(id, { jobOfferId: 'offer-1' }),
        applications.addNote(id, 'two'),
        applications.changeStatus(id, 'interviewing'),
        applications.addContact(id, { name: 'Ana' }),
        applications.addNote(id, 'three'),
      ]);

      // SQLite assigns rowids in insertion order, which is commit order here.
      const rows = await db.prisma.$queryRaw<{ createdAt: number | string | Date }[]>`
        SELECT "createdAt" FROM "ApplicationEvent" WHERE "applicationId" = ${id} ORDER BY rowid`;
      const times = rows.map((row) => new Date(row.createdAt).getTime());
      expect(times).toHaveLength(7);
      expect(times).toEqual([...times].sort((x, y) => x - y));
      const stored = await applications.get(id);
      expect(stored.updatedAt.getTime()).toBeGreaterThanOrEqual(times.at(-1) ?? 0);
      expect(replayStatus(stored.events)).toBe(stored.status);
    });
  });

  describe('history', () => {
    it('replays the events into the stored status', async () => {
      const { id } = await applications.create({ url: 'https://example.com/a', note: 'Found it' });
      await applications.changeStatus(id, 'applied');
      await applications.addNote(id, 'Followed up');
      await applications.changeStatus(id, 'interviewing', { note: 'First round' });
      await applications.addContact(id, { name: 'Ana' });
      await applications.changeStatus(id, 'offer');

      const { status, events } = await applications.get(id);
      expect(status).toBe(ApplicationStatus.offer);
      expect(replayStatus(events)).toBe(status);
      expect(replayStatus(await applications.history(id))).toBe(status);
    });

    it('replays nothing without a created event', () => {
      expect(replayStatus([])).toBeNull();
    });
  });

  describe('deletes', () => {
    it('cascades an application delete to its events and contacts', async () => {
      const { id } = await applications.create({ url: 'https://example.com/a', note: 'n' });
      await applications.addContact(id, { name: 'Ana' });
      const other = await applications.create({ url: 'https://example.com/b' });

      await db.prisma.application.delete({ where: { id } });

      expect(await db.prisma.applicationEvent.count()).toBe(1);
      expect(await db.prisma.applicationEvent.count({ where: { applicationId: other.id } })).toBe(
        1,
      );
      expect(await db.prisma.contact.count()).toBe(0);
    });

    it('keeps the offer id of a created event after the job offer row is deleted', async () => {
      await seedOffer('offer-1');
      const { id } = await applications.create({
        url: 'https://example.com/jobs/offer-1',
        jobOfferId: 'offer-1',
      });

      await db.prisma.jobOffer.delete({ where: { id: 'offer-1' } });

      const stored = await applications.get(id);
      expect(stored.jobOfferId).toBeNull();
      expect(stored.events).toHaveLength(1);
      expect(stored.events[0]).toMatchObject({ type: 'created', jobOfferId: 'offer-1' });
    });

    it('keeps the application and its snapshot when the job offer row is deleted', async () => {
      await seedOffer('offer-1');
      const { id } = await applications.create({ url: 'https://example.com/a' });
      await applications.linkJobOffer(id, {
        jobOfferId: 'offer-1',
        title: 'Software Engineer',
        company: 'Acme Corp',
      });

      await db.prisma.jobOffer.delete({ where: { id: 'offer-1' } });

      const stored = await applications.get(id);
      expect(stored).toMatchObject({
        jobOfferId: null,
        url: 'https://example.com/a',
        title: 'Software Engineer',
        company: 'Acme Corp',
      });
      expect(stored.events.at(-1)).toMatchObject({
        type: 'job_offer_linked',
        jobOfferId: 'offer-1',
      });
    });
  });
});

describe('database failures', () => {
  const calls = [
    ['create', (service: ApplicationsService) => service.create({ url: 'https://example.com' })],
    [
      'changeStatus',
      (service: ApplicationsService) => service.changeStatus('id', ApplicationStatus.applied),
    ],
    ['addNote', (service: ApplicationsService) => service.addNote('id', 'note')],
    [
      'linkJobOffer',
      (service: ApplicationsService) => service.linkJobOffer('id', { jobOfferId: 'offer' }),
    ],
    ['addContact', (service: ApplicationsService) => service.addContact('id', { name: 'name' })],
    [
      'updateContact',
      (service: ApplicationsService) => service.updateContact('id', 'cid', { name: 'name' }),
    ],
    ['removeContact', (service: ApplicationsService) => service.removeContact('id', 'cid')],
    ['get', (service: ApplicationsService) => service.get('id')],
    ['history', (service: ApplicationsService) => service.history('id')],
    ['list', (service: ApplicationsService) => service.list()],
    ['setFollowUp', (service: ApplicationsService) => service.setFollowUp('id', 1000)],
    ['dueFollowUps', (service: ApplicationsService) => service.dueFollowUps()],
  ] as const;

  it.each(calls)('wraps transient failures from %s once with their cause', async (_name, call) => {
    for (const original of [
      new Prisma.PrismaClientKnownRequestError('Unable to start a transaction in the given time', {
        code: 'P2028',
        clientVersion: '7.10.1',
      }),
      new Prisma.PrismaClientKnownRequestError('busy', {
        code: 'P1008',
        clientVersion: '7.10.1',
        meta: { driverAdapterError: { cause: { originalCode: 'SQLITE_BUSY' } } },
      }),
    ]) {
      const reject = vi.fn().mockRejectedValue(original);
      const prisma = {
        $transaction: reject,
        application: { findMany: reject },
      } as unknown as PrismaService;
      const error: unknown = await call(new ApplicationsService(prisma, config)).catch(
        (failure: unknown) => failure,
      );
      expect(error).toBeInstanceOf(DatabaseBusyError);
      expect((error as DatabaseBusyError).cause).toBe(original);
      expect(reject).toHaveBeenCalledOnce();
    }
  });

  it.each([
    new ApplicationNotFoundError('id'),
    Object.assign(new ApplicationNotFoundError('id'), { cause: { code: 'SQLITE_BUSY' } }),
    new Prisma.PrismaClientKnownRequestError('Transaction already closed: ...', {
      code: 'P2028',
      clientVersion: '7.10.1',
    }),
    { code: 'SQLITE_BUSY' },
    Object.assign(new Error('busy'), { code: 'SQLITE_BUSY' }),
    { code: 'SQLITE_CORRUPT' },
    new DatabaseBusyError(new Error('original')),
  ])('preserves domain, fatal and already wrapped errors: %o', async (original) => {
    const prisma = {
      $transaction: vi.fn().mockRejectedValue(original),
    } as unknown as PrismaService;
    await expect(new ApplicationsService(prisma, config).addNote('id', 'note')).rejects.toBe(
      original,
    );
  });
});
