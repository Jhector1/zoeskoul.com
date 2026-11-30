-- Additive private derivative catalog; never rewrite original assets.
BEGIN;
CREATE UNIQUE INDEX "BuildMediaAsset_variant_scope_key" ON "BuildMediaAsset"("id", "ownerId", "buildProjectId", "sha256");
CREATE TABLE "BuildMediaVariant" (
  "identity" VARCHAR(576) NOT NULL PRIMARY KEY,
  "sourceAssetId" VARCHAR(128) NOT NULL,
  "ownerId" VARCHAR(128) NOT NULL,
  "buildProjectId" TEXT NOT NULL,
  "sourceSha256" VARCHAR(64) NOT NULL,
  "profileId" VARCHAR(64) NOT NULL,
  "providerId" VARCHAR(64) NOT NULL,
  "objectKey" VARCHAR(640) NOT NULL,
  "sha256" VARCHAR(64) NOT NULL,
  "mimeType" VARCHAR(128) NOT NULL,
  "byteLength" INTEGER NOT NULL,
  "width" INTEGER NOT NULL,
  "height" INTEGER NOT NULL,
  "durationMs" INTEGER,
  "hasAudio" BOOLEAN NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "BuildMediaVariant_source_scope_fkey" FOREIGN KEY ("sourceAssetId", "ownerId", "buildProjectId", "sourceSha256") REFERENCES "BuildMediaAsset"("id", "ownerId", "buildProjectId", "sha256") ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT "BuildMediaVariant_identity_check" CHECK (
    "sourceAssetId" ~ '^[A-Za-z0-9_-]{10,128}$' AND "ownerId" ~ '^[A-Za-z0-9_-]{4,128}$' AND "buildProjectId" ~ '^[A-Za-z0-9_-]{4,128}$' AND
    "sourceSha256" ~ '^[0-9a-f]{64}$' AND "sha256" ~ '^[0-9a-f]{64}$' AND "providerId" ~ '^[a-z][a-z0-9-]{1,63}$' AND
    "identity" = 'project-media-variants/' || "ownerId" || '/' || "buildProjectId" || '/' || "sourceAssetId" || '/' || "sourceSha256" || '/' || "profileId" AND
    "objectKey" = "identity" || '/' || "sha256"
  ),
  CONSTRAINT "BuildMediaVariant_metadata_check" CHECK (
    "byteLength" BETWEEN 1 AND 20971520 AND "width" BETWEEN 1 AND 1600 AND "height" BETWEEN 1 AND 1600 AND
    (("profileId" IN ('image-thumb-v1','image-card-v1','image-hero-v1') AND "mimeType" = 'image/webp' AND "durationMs" IS NULL AND NOT "hasAudio") OR
     ("profileId" = 'video-poster-v1' AND "mimeType" = 'image/jpeg' AND "durationMs" IS NULL AND NOT "hasAudio") OR
     ("profileId" IN ('video-desktop-v1','video-mobile-v1','video-background-mobile-v1') AND "mimeType" = 'video/mp4' AND "durationMs" IS NOT NULL AND "durationMs" BETWEEN 1 AND 11250 AND "width" % 2 = 0 AND "height" % 2 = 0 AND ("profileId" <> 'video-background-mobile-v1' OR NOT "hasAudio")))
  )
);
CREATE UNIQUE INDEX "BuildMediaVariant_objectKey_key" ON "BuildMediaVariant"("objectKey");
CREATE INDEX "BuildMediaVariant_scope_idx" ON "BuildMediaVariant"("ownerId", "buildProjectId", "sourceAssetId");
COMMIT;
