-- Additive, independent of source, billing and existing generation journals.
CREATE TABLE "ZoeBuildGenerationEmail" (
    "id" VARCHAR(64) NOT NULL,
    "buildProjectId" TEXT NOT NULL,
    "userId" VARCHAR(128) NOT NULL,
    "operationId" VARCHAR(100) NOT NULL,
    "rootExecutionId" VARCHAR(36) NOT NULL,
    "queueRunId" TEXT,
    "recipientSha256" VARCHAR(64) NOT NULL,
    "state" VARCHAR(20) NOT NULL DEFAULT 'pending',
    "outcome" VARCHAR(12),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "nextCheckAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "claimedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    CONSTRAINT "ZoeBuildGenerationEmail_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ZoeBuildGenerationEmail_buildProjectId_fkey" FOREIGN KEY ("buildProjectId") REFERENCES "BuildProject"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ZoeBuildGenerationEmail_state_check" CHECK ("state" IN ('pending','dispatching','accepted','unknown','skipped','expired')),
    CONSTRAINT "ZoeBuildGenerationEmail_outcome_check" CHECK ("outcome" IS NULL OR "outcome" IN ('succeeded','failed','canceled')),
    CONSTRAINT "ZoeBuildGenerationEmail_claim_check" CHECK (("state" = 'pending' AND "claimedAt" IS NULL AND "completedAt" IS NULL) OR ("state" = 'dispatching' AND "claimedAt" IS NOT NULL AND "outcome" IS NOT NULL AND "completedAt" IS NULL) OR ("state" IN ('accepted','unknown') AND "claimedAt" IS NOT NULL AND "outcome" IS NOT NULL AND "completedAt" IS NOT NULL) OR ("state" IN ('skipped','expired') AND "claimedAt" IS NULL AND "completedAt" IS NOT NULL))
);
CREATE INDEX "ZoeBuildGenerationEmail_state_nextCheckAt_id_idx" ON "ZoeBuildGenerationEmail"("state", "nextCheckAt", "id");
CREATE INDEX "ZoeBuildGenerationEmail_buildProjectId_idx" ON "ZoeBuildGenerationEmail"("buildProjectId");
