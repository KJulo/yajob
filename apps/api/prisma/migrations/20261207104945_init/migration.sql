-- CreateTable
CREATE TABLE "JobOffer" (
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
    "firstSeenAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "unpublishedAt" DATETIME,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "JobOfferLocation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "jobOfferId" TEXT NOT NULL,
    "city" TEXT,
    "region" TEXT,
    "country" TEXT,
    CONSTRAINT "JobOfferLocation_jobOfferId_fkey" FOREIGN KEY ("jobOfferId") REFERENCES "JobOffer" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "SearchProfile" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "includeKeywords" JSONB NOT NULL,
    "excludeKeywords" JSONB NOT NULL,
    "location" TEXT,
    "workModes" JSONB NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "JobOfferMatch" (
    "jobOfferId" TEXT NOT NULL,
    "searchProfileId" TEXT NOT NULL,
    "matchedKeywords" JSONB NOT NULL,
    "relevanceScore" REAL NOT NULL,
    "firstMatchedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastMatchedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,

    PRIMARY KEY ("jobOfferId", "searchProfileId"),
    CONSTRAINT "JobOfferMatch_jobOfferId_fkey" FOREIGN KEY ("jobOfferId") REFERENCES "JobOffer" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "JobOfferMatch_searchProfileId_fkey" FOREIGN KEY ("searchProfileId") REFERENCES "SearchProfile" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ScrapeRun" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "source" TEXT NOT NULL,
    "searchProfileId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'running',
    "startedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" DATETIME,
    "found" INTEGER NOT NULL DEFAULT 0,
    "inserted" INTEGER NOT NULL DEFAULT 0,
    "updated" INTEGER NOT NULL DEFAULT 0,
    "errors" INTEGER NOT NULL DEFAULT 0,
    "errorMessage" TEXT,
    CONSTRAINT "ScrapeRun_searchProfileId_fkey" FOREIGN KEY ("searchProfileId") REFERENCES "SearchProfile" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "JobOffer_fingerprint_idx" ON "JobOffer"("fingerprint");

-- CreateIndex
CREATE INDEX "JobOffer_lastSeenAt_idx" ON "JobOffer"("lastSeenAt");

-- CreateIndex
CREATE INDEX "JobOffer_source_lastSeenAt_idx" ON "JobOffer"("source", "lastSeenAt");

-- CreateIndex
CREATE UNIQUE INDEX "JobOffer_source_externalId_key" ON "JobOffer"("source", "externalId");

-- CreateIndex
CREATE INDEX "JobOfferLocation_jobOfferId_idx" ON "JobOfferLocation"("jobOfferId");

-- CreateIndex
CREATE UNIQUE INDEX "SearchProfile_name_key" ON "SearchProfile"("name");

-- CreateIndex
CREATE INDEX "JobOfferMatch_searchProfileId_relevanceScore_idx" ON "JobOfferMatch"("searchProfileId", "relevanceScore");

-- CreateIndex
CREATE INDEX "ScrapeRun_searchProfileId_startedAt_idx" ON "ScrapeRun"("searchProfileId", "startedAt");

-- CreateIndex
CREATE INDEX "ScrapeRun_source_startedAt_idx" ON "ScrapeRun"("source", "startedAt");
