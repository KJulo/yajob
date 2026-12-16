import { afterEach, describe, expect, it } from 'vitest';

import { ApplicationStatus } from '../src/database/index.js';
import { applyMigrations, createTestDatabase, type TestDatabase } from './database.js';

const REMINDERS_MIGRATION = '20261214180000_add_follow_up_reminders';
const SEVEN_DAYS_MS = 7 * 86_400_000;

describe('follow-up reminders backfill migration', () => {
  const databases: TestDatabase[] = [];

  afterEach(async () => {
    while (databases.length > 0) {
      await databases.pop()?.cleanup();
    }
  });

  async function createPreBackfillDb(migrationFinishedAt: Date | null) {
    const db = await createTestDatabase({ stopAfter: REMINDERS_MIGRATION });
    databases.push(db);
    // The current Prisma client selects this later nullable column when seeding the historical fixture.
    await db.prisma.$executeRawUnsafe('ALTER TABLE "Application" ADD COLUMN "canonicalUrl" TEXT');
    await db.prisma.$executeRawUnsafe('ALTER TABLE "JobOffer" ADD COLUMN "canonicalUrl" TEXT');
    await db.prisma.$executeRawUnsafe(
      `UPDATE "_prisma_migrations" SET "finished_at" = ? WHERE "migration_name" = ?`,
      migrationFinishedAt === null ? null : migrationFinishedAt.getTime(),
      REMINDERS_MIGRATION,
    );
    return db;
  }

  it('backfills untouched pre-migration non-final applications and preserves all other rows', async () => {
    const migrationAt = new Date('2026-12-14T18:00:00.500Z');
    const db = await createPreBackfillDb(migrationAt);

    // Confirm `_prisma_migrations.finished_at` matches the schema engine's integer epoch ms format.
    const meta = await db.prisma.$queryRawUnsafe<{ fin_type: string }[]>(
      `SELECT typeof("finished_at") AS fin_type FROM "_prisma_migrations" WHERE "migration_name" = ?`,
      REMINDERS_MIGRATION,
    );
    expect(meta).toEqual([{ fin_type: 'integer' }]);

    const preUpdatedAt = new Date('2026-12-10T12:34:56.789Z');
    const nonZeroMsUpdatedAt = new Date('2026-12-09T07:08:09.456Z');
    const oneMsBefore = new Date(migrationAt.getTime() - 1);
    const postUpdatedAt = new Date(migrationAt.getTime() + 1);
    const existingFollowUp = new Date('2026-12-30T08:00:00.000Z');

    // Non-final NULL rows with updatedAt < T: should be backfilled to updatedAt + 7 days.
    for (const status of [
      ApplicationStatus.saved,
      ApplicationStatus.applied,
      ApplicationStatus.interviewing,
      ApplicationStatus.offer,
    ]) {
      await db.prisma.application.create({
        data: {
          id: `pre-${status}`,
          url: `https://example.com/pre-${status}`,
          status,
          createdAt: preUpdatedAt,
          updatedAt: preUpdatedAt,
          followUpAt: null,
        },
      });
    }

    // Boundary: 1 ms before T should be backfilled; exact T should stay NULL.
    await db.prisma.application.create({
      data: {
        id: 'pre-one-ms-before',
        url: 'https://example.com/pre-one-ms-before',
        status: ApplicationStatus.applied,
        createdAt: oneMsBefore,
        updatedAt: oneMsBefore,
        followUpAt: null,
      },
    });
    await db.prisma.application.create({
      data: {
        id: 'at-migration-instant',
        url: 'https://example.com/at-migration-instant',
        status: ApplicationStatus.applied,
        createdAt: migrationAt,
        updatedAt: migrationAt,
        followUpAt: null,
      },
    });

    // Non-final NULL with updatedAt > T (e.g. cleared via `remind --clear`): stays NULL.
    await db.prisma.application.create({
      data: {
        id: 'post-cleared',
        url: 'https://example.com/post-cleared',
        status: ApplicationStatus.applied,
        createdAt: preUpdatedAt,
        updatedAt: postUpdatedAt,
        followUpAt: null,
      },
    });

    // Non-final with an existing date (even with updatedAt < T): stays unchanged.
    await db.prisma.application.create({
      data: {
        id: 'pre-with-date',
        url: 'https://example.com/pre-with-date',
        status: ApplicationStatus.interviewing,
        createdAt: preUpdatedAt,
        updatedAt: preUpdatedAt,
        followUpAt: existingFollowUp,
      },
    });

    // Dedicated row with non-zero milliseconds to verify exact ms preservation through Prisma.
    await db.prisma.application.create({
      data: {
        id: 'pre-nonzero-ms',
        url: 'https://example.com/pre-nonzero-ms',
        status: ApplicationStatus.applied,
        createdAt: nonZeroMsUpdatedAt,
        updatedAt: nonZeroMsUpdatedAt,
        followUpAt: null,
      },
    });

    // Non-text updatedAt (e.g. raw integer epoch ms) is skipped by `typeof("updatedAt") = 'text'`.
    await db.prisma.$executeRawUnsafe(
      `INSERT INTO "Application" ("id", "url", "status", "createdAt", "updatedAt", "followUpAt") VALUES (?, ?, ?, ?, ?, NULL)`,
      'pre-integer-updated-at',
      'https://example.com/pre-integer-updated-at',
      ApplicationStatus.applied,
      preUpdatedAt.getTime(),
      preUpdatedAt.getTime(),
    );

    // Final statuses with NULL and updatedAt < T: stay NULL.
    for (const status of [ApplicationStatus.rejected, ApplicationStatus.withdrawn]) {
      await db.prisma.application.create({
        data: {
          id: `pre-final-${status}`,
          url: `https://example.com/pre-final-${status}`,
          status,
          createdAt: preUpdatedAt,
          updatedAt: preUpdatedAt,
          followUpAt: null,
        },
      });
    }

    await applyMigrations(db.prisma, {
      startAfter: REMINDERS_MIGRATION,
      stopAfter: '20261215180000_backfill_follow_up_reminders',
    });

    const expectedBackfill = new Date(preUpdatedAt.getTime() + SEVEN_DAYS_MS);
    for (const status of [
      ApplicationStatus.saved,
      ApplicationStatus.applied,
      ApplicationStatus.interviewing,
      ApplicationStatus.offer,
    ]) {
      const row = await db.prisma.application.findUniqueOrThrow({ where: { id: `pre-${status}` } });
      expect(row.followUpAt).toEqual(expectedBackfill);
    }

    // Check raw SQLite storage format matches what the better-sqlite3 Prisma adapter writes.
    const raw = await db.prisma.$queryRawUnsafe<
      { updated_val: string; updated_type: string; follow_val: string; follow_type: string }[]
    >(
      `SELECT CAST("updatedAt" AS TEXT) AS updated_val, typeof("updatedAt") AS updated_type, CAST("followUpAt" AS TEXT) AS follow_val, typeof("followUpAt") AS follow_type FROM "Application" WHERE "id" = 'pre-applied'`,
    );
    expect(raw).toEqual([
      {
        updated_val: '2026-12-10T12:34:56.789+00:00',
        updated_type: 'text',
        follow_val: '2026-12-17T12:34:56.789+00:00',
        follow_type: 'text',
      },
    ]);

    const nonZeroMsRow = await db.prisma.application.findUniqueOrThrow({
      where: { id: 'pre-nonzero-ms' },
    });
    expect(nonZeroMsRow.followUpAt).toEqual(new Date(nonZeroMsUpdatedAt.getTime() + SEVEN_DAYS_MS));

    const integerUpdatedRow = await db.prisma.$queryRawUnsafe<{ follow_up: unknown }[]>(
      `SELECT "followUpAt" AS follow_up FROM "Application" WHERE "id" = 'pre-integer-updated-at'`,
    );
    expect(integerUpdatedRow).toEqual([{ follow_up: null }]);

    const oneMsRow = await db.prisma.application.findUniqueOrThrow({
      where: { id: 'pre-one-ms-before' },
    });
    expect(oneMsRow.followUpAt).toEqual(new Date(oneMsBefore.getTime() + SEVEN_DAYS_MS));

    const atInstantRow = await db.prisma.application.findUniqueOrThrow({
      where: { id: 'at-migration-instant' },
    });
    expect(atInstantRow.followUpAt).toBeNull();

    const clearedRow = await db.prisma.application.findUniqueOrThrow({
      where: { id: 'post-cleared' },
    });
    expect(clearedRow.followUpAt).toBeNull();

    const existingRow = await db.prisma.application.findUniqueOrThrow({
      where: { id: 'pre-with-date' },
    });
    expect(existingRow.followUpAt).toEqual(existingFollowUp);

    for (const status of [ApplicationStatus.rejected, ApplicationStatus.withdrawn]) {
      const row = await db.prisma.application.findUniqueOrThrow({
        where: { id: `pre-final-${status}` },
      });
      expect(row.followUpAt).toBeNull();
    }
  });

  it('updates nothing when the reminders migration row is absent', async () => {
    const db = await createPreBackfillDb(new Date('2026-12-14T18:00:00.000Z'));
    await db.prisma.$executeRawUnsafe(
      `DELETE FROM "_prisma_migrations" WHERE "migration_name" = ?`,
      REMINDERS_MIGRATION,
    );
    const updatedAt = new Date('2026-12-10T12:00:00.000Z');
    await db.prisma.application.create({
      data: {
        id: 'missing-row-app',
        url: 'https://example.com/missing-row',
        status: ApplicationStatus.applied,
        createdAt: updatedAt,
        updatedAt,
        followUpAt: null,
      },
    });

    await applyMigrations(db.prisma, {
      startAfter: REMINDERS_MIGRATION,
      stopAfter: '20261215180000_backfill_follow_up_reminders',
    });

    const row = await db.prisma.application.findUniqueOrThrow({ where: { id: 'missing-row-app' } });
    expect(row.followUpAt).toBeNull();
  });

  it('updates nothing when the reminders migration finished_at is NULL', async () => {
    const db = await createPreBackfillDb(null);
    const updatedAt = new Date('2026-12-10T12:00:00.000Z');
    await db.prisma.application.create({
      data: {
        id: 'null-finished-app',
        url: 'https://example.com/null-finished',
        status: ApplicationStatus.applied,
        createdAt: updatedAt,
        updatedAt,
        followUpAt: null,
      },
    });

    await applyMigrations(db.prisma, {
      startAfter: REMINDERS_MIGRATION,
      stopAfter: '20261215180000_backfill_follow_up_reminders',
    });

    const row = await db.prisma.application.findUniqueOrThrow({
      where: { id: 'null-finished-app' },
    });
    expect(row.followUpAt).toBeNull();
  });
});
