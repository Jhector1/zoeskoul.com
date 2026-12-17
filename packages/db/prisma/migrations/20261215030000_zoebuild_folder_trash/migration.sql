-- Additive reversible folder grouping; existing asset and folder identities remain unchanged.
ALTER TABLE "BuildProjectFileFolder" ADD COLUMN "trashRootId" VARCHAR(128), ADD COLUMN "trashedAt" TIMESTAMP(3);
ALTER TABLE "BuildMediaAsset" ADD COLUMN "folderTrashId" VARCHAR(128);
ALTER TABLE "BuildProjectFileFolder" ADD CONSTRAINT "BuildProjectFileFolder_trash_shape" CHECK (
 ("trashRootId" IS NULL AND "trashedAt" IS NULL) OR
 ("trashRootId" IS NOT NULL AND (("trashRootId" = id AND "trashedAt" IS NOT NULL) OR ("trashRootId" <> id AND "trashedAt" IS NULL)))
);
ALTER TABLE "BuildMediaAsset" ADD CONSTRAINT "BuildMediaAsset_folder_trash_shape" CHECK ("folderTrashId" IS NULL OR "trashedAt" IS NOT NULL);
CREATE INDEX "BuildProjectFileFolder_trash_idx" ON "BuildProjectFileFolder"("buildProjectId","ownerId","trashRootId");
