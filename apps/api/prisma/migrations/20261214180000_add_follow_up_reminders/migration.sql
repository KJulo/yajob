ALTER TABLE "Application" ADD COLUMN "followUpAt" DATETIME;
CREATE INDEX "Application_followUpAt_idx" ON "Application"("followUpAt");
