CREATE TABLE public."BuildMediaOptimizationAttempt" (
  "identity" VARCHAR(576) NOT NULL PRIMARY KEY,
  "ownerId" VARCHAR(128) NOT NULL,
  "buildProjectId" TEXT NOT NULL,
  "sourceAssetId" VARCHAR(128) NOT NULL,
  "sourceSha256" VARCHAR(64) NOT NULL,
  "profileId" VARCHAR(64) NOT NULL,
  "utcDay" VARCHAR(10) NOT NULL,
  "dailySlot" INTEGER NOT NULL,
  "state" VARCHAR(16) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "finishedAt" TIMESTAMP(3),
  CONSTRAINT "BuildMediaOptimizationAttempt_daily_slot_key" UNIQUE ("ownerId", "utcDay", "dailySlot"),
  CONSTRAINT "BuildMediaOptimizationAttempt_integrity_check" CHECK (
    "identity" = 'project-media-variants/' || "ownerId" || '/' || "buildProjectId" || '/' || "sourceAssetId" || '/' || "sourceSha256" || '/' || "profileId"
    AND "sourceSha256" ~ '^[0-9a-f]{64}$'
    AND "profileId" IN ('image-thumb-v1','image-card-v1','image-hero-v1','video-desktop-v1','video-mobile-v1','video-background-mobile-v1','video-poster-v1')
    AND "dailySlot" BETWEEN 1 AND 12
    AND "utcDay" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    AND (("state" = 'reserved' AND "finishedAt" IS NULL) OR ("state" IN ('ready','uncertain') AND "finishedAt" IS NOT NULL))
  )
);
