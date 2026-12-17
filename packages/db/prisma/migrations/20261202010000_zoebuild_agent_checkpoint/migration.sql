-- Private durable drafts; no mutation of saved source or credit balances.
CREATE TABLE "ZoeBuildAgentCheckpoint" (
  "buildProjectId" TEXT NOT NULL,
  "userId" VARCHAR(128) NOT NULL,
  "operationId" VARCHAR(100) NOT NULL,
  "sourceVersion" INTEGER NOT NULL CHECK ("sourceVersion" > 0),
  "requestSha256" VARCHAR(64) NOT NULL,
  "nextStep" INTEGER NOT NULL CHECK ("nextStep" BETWEEN 0 AND 12),
  "phase" VARCHAR(24) NOT NULL CHECK ("phase" IN ('working','proposal-ready')),
  "stagedFileCount" INTEGER NOT NULL CHECK ("stagedFileCount" >= 0),
  "keyId" VARCHAR(32) NOT NULL,
  "nonce" VARCHAR(24) NOT NULL,
  "tag" VARCHAR(32) NOT NULL,
  "ciphertext" TEXT NOT NULL,
  "contentSha256" VARCHAR(64) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ZoeBuildAgentCheckpoint_pkey" PRIMARY KEY ("buildProjectId","userId","operationId"),
  CONSTRAINT "ZoeBuildAgentCheckpoint_buildProjectId_fkey" FOREIGN KEY ("buildProjectId") REFERENCES "BuildProject"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "zoebuild_agent_checkpoint_owner_idx" ON "ZoeBuildAgentCheckpoint"("buildProjectId","userId","updatedAt");
