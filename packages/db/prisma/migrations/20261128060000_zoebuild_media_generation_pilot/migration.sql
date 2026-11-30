-- Additive, ZoeBuild-only operator-funded generation dispatch audit.
CREATE TABLE "BuildMediaGenerationJob" (
  "id" VARCHAR(36) NOT NULL,
  "ownerId" VARCHAR(128) NOT NULL,
  "buildProjectId" TEXT NOT NULL,
  "kind" VARCHAR(16) NOT NULL,
  "providerId" VARCHAR(64) NOT NULL,
  "modelId" VARCHAR(128) NOT NULL,
  "requestSha256" VARCHAR(64) NOT NULL,
  "assetId" VARCHAR(128) NOT NULL,
  "state" VARCHAR(24) NOT NULL,
  "funding" VARCHAR(32) NOT NULL,
  "utcDay" VARCHAR(10) NOT NULL,
  "dailySlot" INTEGER NOT NULL,
  "providerJobId" VARCHAR(200),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "BuildMediaGenerationJob_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "BuildMediaGenerationJob_pilot_check" CHECK (
    "kind" IN ('image','video') AND "state" IN ('dispatching','completed','uncertain')
    AND "funding" = 'operator-pilot' AND "dailySlot" BETWEEN 1 AND 3
    AND "utcDay" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
  )
);
CREATE UNIQUE INDEX "BuildMediaGenerationJob_assetId_key" ON "BuildMediaGenerationJob"("assetId");
CREATE UNIQUE INDEX "BuildMediaGenerationJob_daily_slot_key" ON "BuildMediaGenerationJob"("ownerId", "utcDay", "dailySlot");
CREATE INDEX "BuildMediaGenerationJob_scope_idx" ON "BuildMediaGenerationJob"("ownerId", "buildProjectId", "createdAt");
