-- Date formats verified against a scratch SQLite DB deployed via `prisma migrate deploy`
-- and written via PrismaClient + `@prisma/adapter-better-sqlite3`:
--   * `Application.updatedAt` / `followUpAt`: TEXT, UTC ISO-8601 with ms and `+00:00`
--     (e.g. '2026-12-10T12:34:56.789+00:00').
--   * `_prisma_migrations.finished_at`: INTEGER, Unix epoch milliseconds
--     (e.g. 1797356986488).
-- The 7-day offset is the `FOLLOW_UP_DAYS` default, fixed here because SQL cannot read the env.
-- Both sides are compared with `julianday()` (supported on every SQLite 3.x); if the migration
-- row is absent or `finished_at` is NULL, the subquery returns NULL and no rows are updated.
UPDATE "Application"
SET "followUpAt" = strftime('%Y-%m-%dT%H:%M:%f', "updatedAt", '+7 days') || '+00:00'
WHERE "followUpAt" IS NULL
  AND "status" NOT IN ('rejected', 'withdrawn')
  AND typeof("updatedAt") = 'text'
  AND julianday("updatedAt") < (
    SELECT MIN(
      CASE typeof("finished_at")
        WHEN 'integer' THEN julianday("finished_at" / 1000.0, 'unixepoch')
        WHEN 'real' THEN julianday("finished_at" / 1000.0, 'unixepoch')
        ELSE julianday("finished_at")
      END
    )
    FROM "_prisma_migrations"
    WHERE "migration_name" = '20261214180000_add_follow_up_reminders'
      AND "rolled_back_at" IS NULL
  );
