-- V1: the per-day ordinal identifies a durable journal entry; it is not a
-- quota. Preserve existing funding, lifecycle, uniqueness and immutable
-- reservation constraints. No data is rewritten or removed.
BEGIN;
ALTER TABLE "BuildMediaGenerationJob" DROP CONSTRAINT "BuildMediaGenerationJob_pilot_check";
ALTER TABLE "BuildMediaGenerationJob" ADD CONSTRAINT "BuildMediaGenerationJob_pilot_check" CHECK (
  "funding" IN ('operator-pilot','credit-metered') AND "dailySlot" >= 1
  AND "utcDay" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
  AND "pollAttempts" BETWEEN 0 AND 60
  AND (("kind" = 'image' AND "state" IN ('dispatching','completed','uncertain')
    AND "videoAspectRatio" IS NULL AND "videoDurationSeconds" IS NULL
    AND "providerJobId" IS NULL AND "pollAttempts" = 0)
    OR ("kind" = 'video' AND "state" IN ('dispatching','pending','completed','failed','uncertain')
      AND "videoAspectRatio" IS NOT NULL AND "videoAspectRatio" IN ('16:9','9:16')
      AND "videoDurationSeconds" IS NOT NULL AND "videoDurationSeconds" IN (5,10)
      AND ("providerJobId" IS NULL OR "providerJobId" ~ '^v1_[A-Za-z0-9_-]{1,197}$')
      AND ("state" NOT IN ('pending','completed') OR "providerJobId" IS NOT NULL)))
  AND (("state" = 'pending' AND "nextPollAt" IS NOT NULL)
    OR ("state" <> 'pending' AND "nextPollAt" IS NULL AND "pollLeaseId" IS NULL AND "pollLeaseUntil" IS NULL))
  AND (("pollLeaseId" IS NULL AND "pollLeaseUntil" IS NULL)
    OR ("pollLeaseId" IS NOT NULL AND "pollLeaseUntil" IS NOT NULL))
);
ALTER TABLE "BuildMediaOptimizationAttempt" DROP CONSTRAINT "BuildMediaOptimizationAttempt_integrity_check";
ALTER TABLE "BuildMediaOptimizationAttempt" ADD CONSTRAINT "BuildMediaOptimizationAttempt_integrity_check" CHECK (
    "identity" = 'project-media-variants/' || "ownerId" || '/' || "buildProjectId" || '/' || "sourceAssetId" || '/' || "sourceSha256" || '/' || "profileId"
    AND "sourceSha256" ~ '^[0-9a-f]{64}$'
    AND "profileId" IN ('image-thumb-v1','image-card-v1','image-hero-v1','video-desktop-v1','video-mobile-v1','video-background-mobile-v1','video-poster-v1')
    AND "dailySlot" >= 1
    AND "utcDay" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    AND (("state" = 'reserved' AND "finishedAt" IS NULL) OR ("state" IN ('ready','uncertain') AND "finishedAt" IS NOT NULL))
);
COMMIT;
