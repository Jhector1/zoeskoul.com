-- Expand the existing globally unique hostname journal; preserve all rows and provider IDs.
ALTER TABLE "BuildProject" ADD COLUMN "primaryCustomHostname" VARCHAR(253),
  ADD COLUMN "redirectCustomDomains" BOOLEAN NOT NULL DEFAULT true;
CREATE INDEX "BuildCustomDomain_buildProjectId_idx" ON "BuildCustomDomain"("buildProjectId");
DROP INDEX "BuildCustomDomain_buildProjectId_key";
