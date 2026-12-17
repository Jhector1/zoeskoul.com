-- Retain the original intent, never counterfeit provider completion or advance a fence.
-- The routine deployment rehearses this transaction with publication workers stopped.
BEGIN;
ALTER TABLE "BuildHostedPublicationOperation"
  ADD COLUMN "supersededAt" TIMESTAMP(3),
  ADD COLUMN "supersededBy" VARCHAR(128),
  ADD CONSTRAINT "HostedPublicationOperation_supersession_check" CHECK (
    ("supersededAt" IS NULL AND "supersededBy" IS NULL) OR
    ("supersededAt" IS NOT NULL AND "supersededBy" IS NOT NULL AND
     "supersededBy" <> id AND "supersededBy" ~ '^[A-Za-z0-9_-]{4,128}$' AND
     action = 'publish' AND "expectedGeneration" = 0 AND
     "completedAt" IS NULL AND "activationToken" IS NULL)
  );
CREATE UNIQUE INDEX "HostedPublicationOperation_successor_key"
  ON "BuildHostedPublicationOperation"("supersededBy");
ALTER TABLE "BuildHostedPublicationOperation" ADD CONSTRAINT "HostedPublicationOperation_successor_fkey"
  FOREIGN KEY ("supersededBy") REFERENCES "BuildHostedPublicationOperation"(id)
  ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;
-- Existing uniqueness remains until both replacement indexes exist. The old
-- generation index is replaced only in this single transactional migration.
CREATE UNIQUE INDEX "HostedPublicationOperation_current_generation_key"
  ON "BuildHostedPublicationOperation"("buildProjectId", "expectedGeneration") WHERE "supersededBy" IS NULL;
CREATE UNIQUE INDEX "HostedPublicationOperation_current_pending_key"
  ON "BuildHostedPublicationOperation"("buildProjectId") WHERE "completedAt" IS NULL AND "supersededBy" IS NULL;
DROP INDEX "HostedPublicationOperation_project_generation_key";
DROP INDEX "BuildHostedPublicationOperation_one_pending_key";
COMMIT;
