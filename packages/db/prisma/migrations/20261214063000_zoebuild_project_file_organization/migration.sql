-- Additive logical metadata; no R2 operations or retained-byte changes.
ALTER TABLE "BuildMediaAsset" ADD COLUMN "displayName" VARCHAR(240), ADD COLUMN "folderId" VARCHAR(128);
CREATE INDEX "BuildMediaAsset_folder_idx" ON "BuildMediaAsset"("buildProjectId", "ownerId", "folderId", "createdAt");
CREATE TABLE "BuildProjectFileFolder" (
    "id" VARCHAR(128) NOT NULL,
    "buildProjectId" TEXT NOT NULL,
    "ownerId" VARCHAR(128) NOT NULL,
    "parentId" VARCHAR(128) NOT NULL DEFAULT '',
    "name" VARCHAR(80) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "BuildProjectFileFolder_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "BuildProjectFileFolder_buildProjectId_fkey" FOREIGN KEY ("buildProjectId") REFERENCES "BuildProject"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "BuildProjectFileFolder_sibling_key" ON "BuildProjectFileFolder"("buildProjectId", "ownerId", "parentId", "name");
CREATE INDEX "BuildProjectFileFolder_children_idx" ON "BuildProjectFileFolder"("buildProjectId", "ownerId", "parentId", "id");
