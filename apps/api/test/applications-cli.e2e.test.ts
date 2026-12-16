import { Prisma } from '../src/database/index.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { formatLocalDateTime } from '../src/cli/format-local-date.js';
import { runCli } from '../src/cli/run-cli.js';
import { JobOfferQueryService } from '../src/modules/discovery/index.js';
import { createTestDatabase, type TestDatabase } from './database.js';

async function yajob(...args: string[]) {
  let stdout = '';
  let stderr = '';
  const exitCode = await runCli(args, {
    streams: {
      out: (text) => {
        stdout += text;
      },
      err: (text) => {
        stderr += text;
      },
    },
  });
  return { exitCode, stdout, stderr };
}

describe('application CLI', () => {
  let db: TestDatabase;
  let previous: string | undefined;
  beforeEach(async () => {
    db = await createTestDatabase();
    previous = process.env.DATABASE_URL;
    process.env.DATABASE_URL = db.url;
  });
  afterEach(async () => {
    if (previous === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previous;
    await db.cleanup();
  });

  it('explains a busy database when an offer lookup fails', async () => {
    const findById = vi.spyOn(JobOfferQueryService.prototype, 'findById').mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('query failed', {
        code: 'P2034',
        clientVersion: '7.10.1',
      }),
    );
    try {
      expect(await yajob('apply', 'offer')).toEqual({
        exitCode: 1,
        stdout: '',
        stderr:
          'yajob: The database is busy (a scrape may be writing). Try again in a moment. (query failed)\n',
      });
      expect(findById).toHaveBeenCalledOnce();
    } finally {
      findById.mockRestore();
    }
  });

  it('sets, lists and clears follow-up reminders and validates options', async () => {
    expect((await yajob('reminders')).stdout).toContain('No follow-ups due.');
    await yajob('apply', 'https://example.com', '--status', 'applied');
    const app = await db.prisma.application.findFirstOrThrow();
    const remind = await yajob('remind', app.id, '--in', '2d');
    const updated = await db.prisma.application.findUniqueOrThrow({ where: { id: app.id } });
    expect(updated.followUpAt).not.toBeNull();
    if (updated.followUpAt === null) throw new Error('Expected followUpAt to be set.');
    expect(remind.stdout).toBe(
      `Follow-up for application ${app.id} set to ${formatLocalDateTime(updated.followUpAt)}.\n`,
    );
    expect((await yajob('reminders')).stdout).toContain('No follow-ups due.');
    const dueAt = new Date(2020, 0, 5, 9, 5, 30);
    await db.prisma.application.update({
      where: { id: app.id },
      data: { followUpAt: dueAt },
    });
    const dueOutput = (await yajob('reminders')).stdout;
    expect(dueOutput).toContain(app.id);
    expect(dueOutput).toContain(formatLocalDateTime(dueAt));
    expect(dueOutput).toContain('2020-01-05 09:05');
    expect((await yajob('remind', app.id, '--clear')).stdout).toContain(
      `Follow-up for application ${app.id} cleared.`,
    );
    expect((await yajob('remind', app.id)).stderr).toContain(
      'Use either --in <duration> or --clear.',
    );
    expect((await yajob('remind', app.id, '--in', '2d', '--clear')).stderr).toContain(
      'Use either --in <duration> or --clear.',
    );
    await yajob('status', app.id, 'rejected');
    expect((await yajob('remind', app.id, '--in', '2d')).stderr).toContain(
      `Application ${app.id} is rejected; final applications have no follow-up.`,
    );
    expect((await yajob('remind', 'missing', '--clear')).stderr).toContain(
      'No application with id "missing".',
    );
  });

  it('creates offer snapshots safely and rejects duplicate and unknown offers', async () => {
    const offer = await db.prisma.jobOffer.create({
      data: {
        id: 'offer',
        source: 'board',
        externalId: '123',
        url: 'https://example.com/job',
        title: 'Dev\u001b',
        company: 'Acme',
        unpublishedAt: new Date(),
      },
    });
    const result = await yajob('apply', offer.id);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('Dev\\u001b at Acme');
    expect(await db.prisma.application.findFirst()).toMatchObject({
      jobOfferId: offer.id,
      url: offer.url,
      title: offer.title,
      company: offer.company,
      source: offer.source,
      status: 'applied',
    });
    expect((await yajob('apply', offer.id)).stderr).toContain('already has application');
    expect((await yajob('apply', offer.url)).stderr).toContain(
      'Job offer "offer" already has application',
    );
    expect((await yajob('apply', 'missing')).stderr).toContain(
      'No job offer with id "missing". To apply to a URL, include http:// or https://.',
    );
  });

  it('links an application made from a stored URL, including normalized URLs', async () => {
    const offer = await db.prisma.jobOffer.create({
      data: {
        id: 'url-offer',
        source: 'board',
        externalId: 'url',
        url: 'https://example.org/',
        title: 'Engineer',
        company: 'Acme',
      },
    });
    const result = await yajob('apply', 'HTTPS://EXAMPLE.ORG');
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('Engineer at Acme');
    expect(await db.prisma.application.findFirst()).toMatchObject({
      jobOfferId: offer.id,
      url: offer.url,
      title: offer.title,
      company: offer.company,
      source: offer.source,
    });
  });

  it('deduplicates URL variants and accepts a different path', async () => {
    expect((await yajob('apply', 'https://a.example/x')).exitCode).toBe(0);
    for (const url of [
      'https://a.example/x',
      'https://A.EXAMPLE/x',
      'https://a.example/x/',
      'https://a.example/x/?utm_source=test#top',
    ]) {
      const duplicate = await yajob('apply', url);
      expect(duplicate.exitCode).toBe(1);
      expect(duplicate.stderr).toContain('already exists for this URL');
    }
    expect(await db.prisma.application.count()).toBe(1);
    expect((await yajob('apply', 'https://a.example/y')).exitCode).toBe(0);
    expect(await db.prisma.application.count()).toBe(2);
  });

  it('creates separate applications for distinct route fragments', async () => {
    expect((await yajob('apply', 'https://board.test/#/job/1')).exitCode).toBe(0);
    expect((await yajob('apply', 'https://board.test/#/job/2')).exitCode).toBe(0);
    expect(await db.prisma.application.count()).toBe(2);
  });

  it('links the oldest matching URL application to a later offer and adds a note', async () => {
    await yajob('apply', 'https://a.example/x', '--status', 'saved');
    const original = await db.prisma.application.findFirstOrThrow();
    const offer = await db.prisma.jobOffer.create({
      data: {
        id: 'later',
        source: 'board',
        externalId: 'later',
        url: 'https://A.EXAMPLE/x',
        title: 'Engineer',
        company: 'Acme',
      },
    });
    const result = await yajob('apply', offer.id, '--note', 'follow up');
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain(
      `Linked existing application ${original.id} to job offer later: Engineer at Acme`,
    );
    const linked = await db.prisma.application.findUniqueOrThrow({
      where: { id: original.id },
      include: { events: true },
    });
    expect(result.stdout).toContain(`Application ${original.id}: saved → applied`);
    expect(linked.jobOfferId).toBe(offer.id);
    expect(linked.status).toBe('applied');
    expect(linked.appliedAt).not.toBeNull();
    expect(linked.events.filter((event) => event.type === 'status_changed')).toHaveLength(1);
    expect(linked.events.filter((event) => event.type === 'job_offer_linked')).toHaveLength(1);
    expect(linked.events.some((event) => event.note === 'follow up')).toBe(true);
    expect(await db.prisma.application.count()).toBe(1);
    const duplicate = await yajob('apply', offer.id);
    expect(duplicate.exitCode).toBe(1);
    expect(duplicate.stderr).toContain(`Job offer "later" already has application ${original.id}.`);
  });

  it('keeps an interviewing application when the requested transition is invalid', async () => {
    await yajob('apply', 'https://a.example/interview');
    const original = await db.prisma.application.findFirstOrThrow();
    await yajob('status', original.id, 'interviewing');
    const offer = await db.prisma.jobOffer.create({
      data: {
        id: 'interview',
        source: 'board',
        externalId: 'interview',
        url: original.url,
        title: 'Engineer',
        company: 'Acme',
      },
    });
    const result = await yajob('apply', offer.id, '--note', 'follow up');
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain(
      `Application ${original.id} stays interviewing; it cannot move to applied.`,
    );
    const linked = await db.prisma.application.findUniqueOrThrow({
      where: { id: original.id },
      include: { events: true },
    });
    expect(linked).toMatchObject({ jobOfferId: offer.id, status: 'interviewing' });
    expect(linked.events.some((event) => event.note === 'follow up')).toBe(true);
  });

  it('allows a new URL application after rejection', async () => {
    await yajob('apply', 'https://a.example/rejected');
    const original = await db.prisma.application.findFirstOrThrow();
    await yajob('status', original.id, 'rejected');
    expect((await yajob('apply', original.url)).exitCode).toBe(0);
    expect(await db.prisma.application.count()).toBe(2);
  });

  it('applies by URL to a free repost after the earlier owner withdraws', async () => {
    const url = 'https://a.example/reposted';
    await db.prisma.jobOffer.create({
      data: {
        id: 'old',
        source: 'board',
        externalId: 'old',
        url,
        title: 'Old',
        company: 'Acme',
        firstSeenAt: new Date(0),
      },
    });
    await yajob('apply', 'old');
    const owner = await db.prisma.application.findFirstOrThrow();
    await yajob('status', owner.id, 'withdrawn');
    await db.prisma.jobOffer.create({
      data: {
        id: 'new',
        source: 'board',
        externalId: 'new',
        url,
        title: 'New',
        company: 'Acme',
        firstSeenAt: new Date(1),
      },
    });
    const result = await yajob('apply', url);
    expect(result.exitCode).toBe(0);
    expect(await db.prisma.application.findFirst({ where: { jobOfferId: 'new' } })).toMatchObject({
      title: 'New',
    });
  });

  it('creates an unlinked snapshot when the offer belongs to a withdrawn application', async () => {
    const offer = await db.prisma.jobOffer.create({
      data: {
        id: 'withdrawn-offer',
        source: 'board',
        externalId: 'withdrawn',
        url: 'https://a.example/withdrawn',
        title: 'Engineer',
        company: 'Acme',
      },
    });
    await yajob('apply', offer.id);
    const original = await db.prisma.application.findFirstOrThrow();
    await yajob('status', original.id, 'withdrawn');
    const result = await yajob('apply', offer.id);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain(
      `Not linked: job offer ${offer.id} belongs to the earlier application ${original.id} (withdrawn).`,
    );
    expect(
      await db.prisma.application.findFirstOrThrow({ where: { jobOfferId: null } }),
    ).toMatchObject({
      url: offer.url,
      title: offer.title,
      company: offer.company,
      source: offer.source,
    });
    expect(await db.prisma.application.count()).toBe(2);
    expect((await yajob('apply', offer.id)).stderr).toContain('already exists for this URL.');
  });

  it('does not link a final unlinked URL application to an offer', async () => {
    await yajob('apply', 'https://a.example/final');
    const original = await db.prisma.application.findFirstOrThrow();
    await yajob('status', original.id, 'rejected');
    const offer = await db.prisma.jobOffer.create({
      data: {
        id: 'final-url',
        source: 'board',
        externalId: 'final-url',
        url: original.url,
        title: 'Engineer',
        company: 'Acme',
      },
    });
    expect((await yajob('apply', offer.id)).exitCode).toBe(0);
    expect(
      await db.prisma.application.findUniqueOrThrow({ where: { id: original.id } }),
    ).toMatchObject({ jobOfferId: null, status: 'rejected' });
    expect(
      await db.prisma.application.findFirstOrThrow({ where: { jobOfferId: offer.id } }),
    ).toMatchObject({ status: 'applied' });
    expect(await db.prisma.application.count()).toBe(2);
  });

  it('uses the URL for blank offer titles and omits blank companies', async () => {
    const blankTitle = await db.prisma.jobOffer.create({
      data: {
        id: 'blank-title',
        source: 'board',
        externalId: 'blank-title',
        url: 'https://a.example/blank',
        title: ' ',
        company: 'Acme',
      },
    });
    const blankCompany = await db.prisma.jobOffer.create({
      data: {
        id: 'blank-company',
        source: 'board',
        externalId: 'blank-company',
        url: 'https://a.example/title',
        title: 'Engineer',
        company: ' ',
      },
    });
    expect((await yajob('apply', blankTitle.id)).stdout).toContain(
      ': https://a.example/blank at Acme',
    );
    expect((await yajob('apply', blankCompany.id)).stdout).toContain(': Engineer\n');
  });

  it('creates URLs with options and validates inputs', async () => {
    expect((await yajob('apply', 'https://example.com')).exitCode).toBe(0);
    expect(
      (await yajob('apply', 'https://example.org/job', '--status', 'saved', '--note', '  hello  '))
        .exitCode,
    ).toBe(0);
    const saved = await db.prisma.application.findFirstOrThrow({
      where: { status: 'saved' },
      include: { events: true },
    });
    expect(saved).toMatchObject({
      title: null,
      company: null,
      source: null,
      url: 'https://example.org/job',
    });
    expect(saved.events.some((event) => event.note === 'hello')).toBe(true);
    expect((await yajob('apply', 'http://')).stderr).toContain('Invalid URL');
    expect((await yajob('apply', 'ftp://example.com')).stderr).toContain(
      'Invalid URL. Expected an HTTP or HTTPS URL.',
    );
    expect((await yajob('apply', 'https://example.com/\u001b')).stderr).toContain(
      'The URL cannot contain',
    );
    expect((await yajob('apply', 'https://example.com', '--note', '  ')).stderr).toContain(
      'note cannot be empty',
    );
    expect((await yajob('apply', 'https://example.com', '--status', 'offer')).stderr).toContain(
      'saved or applied',
    );
  });

  it('changes status, adds notes and reports invalid transitions and missing applications', async () => {
    await yajob('apply', 'https://example.com', '--status', 'saved');
    const application = await db.prisma.application.findFirstOrThrow();
    expect((await yajob('status', application.id, 'applied', '--note', 'sent')).stdout).toContain(
      'saved → applied',
    );
    expect((await yajob('status', application.id, 'offer')).stderr).toContain(
      'Allowed next: interviewing, rejected, withdrawn.',
    );
    expect((await yajob('status', application.id, 'rejected')).exitCode).toBe(0);
    expect((await yajob('status', application.id, 'applied')).stderr).toContain(
      'Allowed next: none (final status).',
    );
    expect((await yajob('note', application.id, 'called', 'recruiter', 'today')).stdout).toContain(
      'Added note',
    );
    expect(
      await db.prisma.applicationEvent.findFirst({
        where: { applicationId: application.id, note: 'called recruiter today' },
      }),
    ).not.toBeNull();
    expect((await yajob('note', application.id, '--', '-10% counter')).exitCode).toBe(0);
    expect(
      await db.prisma.applicationEvent.findFirst({
        where: { applicationId: application.id, note: '-10% counter' },
      }),
    ).not.toBeNull();
    expect((await yajob('note', 'missing', 'hello')).stderr).toContain(
      'No application with id "missing".',
    );
    expect((await yajob('status', 'missing', 'saved')).stderr).toContain(
      'No application with id "missing".',
    );
    expect((await yajob('status', application.id, 'bogus')).stderr).toContain('Invalid status');
    expect((await yajob('note', application.id, 'bad\ntext')).stderr).toContain(
      'The note cannot contain',
    );
  });

  it('lists by status and activity and reports empty results', async () => {
    expect((await yajob('applications')).stdout).toBe('No applications found.\n');
    await yajob('apply', 'https://example.com/a', '--status', 'saved');
    await yajob('apply', 'https://example.com/b');
    await yajob('apply', 'https://example.com/c');
    const old = await db.prisma.application.findFirstOrThrow({
      where: { url: 'https://example.com/c' },
    });
    await db.prisma.application.update({
      where: { id: old.id },
      data: { updatedAt: new Date('2000-01-01') },
    });
    const list = await yajob(
      'applications',
      '--status',
      'saved,interviewing',
      '--status',
      'applied',
      '--since',
      '7d',
    );
    expect(list.stdout).toContain('ID');
    expect(list.stdout).toContain('https://example.com/a');
    expect(list.stdout).toContain('https://example.com/b');
    expect(list.stdout).not.toContain('https://example.com/c');
    expect((await yajob('applications', '--status', 'offer')).stdout).toBe(
      'No applications found.\n',
    );
    expect((await yajob('applications', '--status', ',')).stderr).toContain(
      'At least one status is required.',
    );
    expect((await yajob('applications', '--status', ' ')).stderr).toContain(
      'At least one status is required.',
    );
    expect((await yajob('applications', '--status', 'bad\u001b')).stderr).toContain('bad\\u001b');
  });
});
