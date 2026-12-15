-- Date formats verified against a scratch SQLite DB deployed via `prisma migrate deploy`
-- and written via PrismaClient + `@prisma/adapter-better-sqlite3`:
--   * `Application.updatedAt` / `followUpAt`: TEXT, UTC ISO-8601 with ms and `+00:00`
--     (e.g. '2026-12-10T12:34:56.789+00:00').
--   * `_prisma_migrations.finished_at`: INTEGER, Unix epoch milliseconds
--     (e.g. 1797356986488).
-- Both sides are compared as Unix seconds (sub-second precision); if the migration row is
-- absent or `finished_at` is NULL, the subquery returns NULL and no rows are updated.
UPDATE "Application"
SET "followUpAt" = strftime('%Y-%m-%dT%H:%M:%f+00:00', "updatedAt", '+7 days')
WHERE "followUpAt" IS NULL
  AND "status" NOT IN ('rejected', 'withdrawn')
  AND unixepoch("updatedAt", 'subsec') < (
    SELECT MIN(
      CASE typeof("finished_at")
        WHEN 'integer' THEN "finished_at" / 1000.0
        WHEN 'real' THEN "finished_at" / 1000.0
        ELSE unixepoch("finished_at", 'subsec')
      END
    )
    FROM "_prisma_migrations"
    WHERE "migration_name" = '20261214180000_add_follow_up_reminders'
      AND "rolled_back_at" IS NULL
  );
