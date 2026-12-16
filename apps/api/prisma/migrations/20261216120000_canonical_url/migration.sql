ALTER TABLE "JobOffer" ADD COLUMN "canonicalUrl" TEXT;
ALTER TABLE "Application" ADD COLUMN "canonicalUrl" TEXT;
CREATE INDEX "JobOffer_canonicalUrl_idx" ON "JobOffer"("canonicalUrl");
CREATE INDEX "Application_canonicalUrl_idx" ON "Application"("canonicalUrl");
