-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_JobOffer" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "source" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "company" TEXT NOT NULL,
    "companyUrl" TEXT,
    "locationRaw" TEXT,
    "workMode" TEXT,
    "seniority" TEXT,
    "salaryRaw" TEXT,
    "salaryMin" REAL,
    "salaryMax" REAL,
    "salaryCurrency" TEXT,
    "salaryPeriod" TEXT,
    "description" TEXT,
    "tags" JSONB,
    "publishedAt" DATETIME,
    "publishedAtPrecision" TEXT,
    "fingerprint" TEXT,
    "duplicateOfId" TEXT,
    "firstSeenAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "unpublishedAt" DATETIME,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "JobOffer_duplicateOfId_fkey" FOREIGN KEY ("duplicateOfId") REFERENCES "JobOffer" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_JobOffer" ("company", "companyUrl", "description", "externalId", "fingerprint", "firstSeenAt", "id", "lastSeenAt", "locationRaw", "publishedAt", "publishedAtPrecision", "salaryCurrency", "salaryMax", "salaryMin", "salaryPeriod", "salaryRaw", "seniority", "source", "tags", "title", "unpublishedAt", "updatedAt", "url", "workMode") SELECT "company", "companyUrl", "description", "externalId", "fingerprint", "firstSeenAt", "id", "lastSeenAt", "locationRaw", "publishedAt", "publishedAtPrecision", "salaryCurrency", "salaryMax", "salaryMin", "salaryPeriod", "salaryRaw", "seniority", "source", "tags", "title", "unpublishedAt", "updatedAt", "url", "workMode" FROM "JobOffer";
DROP TABLE "JobOffer";
ALTER TABLE "new_JobOffer" RENAME TO "JobOffer";
CREATE INDEX "JobOffer_fingerprint_idx" ON "JobOffer"("fingerprint");
CREATE INDEX "JobOffer_duplicateOfId_idx" ON "JobOffer"("duplicateOfId");
CREATE INDEX "JobOffer_lastSeenAt_idx" ON "JobOffer"("lastSeenAt");
CREATE INDEX "JobOffer_source_lastSeenAt_idx" ON "JobOffer"("source", "lastSeenAt");
CREATE UNIQUE INDEX "JobOffer_source_externalId_key" ON "JobOffer"("source", "externalId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
