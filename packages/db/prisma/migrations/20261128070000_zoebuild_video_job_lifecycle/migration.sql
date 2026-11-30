-- Additive job lifecycle; existing image jobs retain their original semantics.
ALTER TABLE "BuildMediaGenerationJob"
  ADD COLUMN "videoAspectRatio" VARCHAR(4),
  ADD COLUMN "videoDurationSeconds" INTEGER,
  ADD COLUMN "nextPollAt" TIMESTAMP(3),
  ADD COLUMN "pollLeaseId" VARCHAR(36),
  ADD COLUMN "pollLeaseUntil" TIMESTAMP(3),
  ADD COLUMN "pollAttempts" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "BuildMediaGenerationJob" DROP CONSTRAINT "BuildMediaGenerationJob_pilot_check";
ALTER TABLE "BuildMediaGenerationJob" ADD CONSTRAINT "BuildMediaGenerationJob_pilot_check" CHECK (
  "funding" = 'operator-pilot' AND "dailySlot" BETWEEN 1 AND 3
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
CREATE INDEX "BuildMediaGenerationJob_poll_idx" ON "BuildMediaGenerationJob"("kind", "state", "nextPollAt");
