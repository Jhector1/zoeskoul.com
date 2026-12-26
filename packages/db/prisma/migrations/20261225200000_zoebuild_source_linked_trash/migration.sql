-- Exact immutable source revision before a linked original entered Trash.
ALTER TABLE "BuildMediaAsset" ADD COLUMN "sourceTrashVersion" INTEGER;
ALTER TABLE "BuildMediaAsset" ADD CONSTRAINT "BuildMediaAsset_source_trash_version_check"
  CHECK ("sourceTrashVersion" IS NULL OR ("sourceTrashVersion" > 0 AND "trashedAt" IS NOT NULL));
