-- Logical trash only; retained originals, variants and ledger remain intact.
ALTER TABLE "BuildMediaAsset" ADD COLUMN "trashedAt" TIMESTAMP(3);
CREATE INDEX "BuildMediaAsset_trash_idx" ON "BuildMediaAsset"("buildProjectId", "ownerId", "trashedAt", "createdAt");
