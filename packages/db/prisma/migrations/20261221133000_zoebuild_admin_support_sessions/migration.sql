-- Separate delegated workspace sessions. These are never platform login sessions.
BEGIN;
CREATE TABLE "ZoeBuildSupportSession" (
  "ticketHash" TEXT PRIMARY KEY CHECK ("ticketHash" ~ '^[a-f0-9]{64}$'),
  "sessionHash" TEXT UNIQUE CHECK ("sessionHash" ~ '^[a-f0-9]{64}$'),
  "actorId" TEXT NOT NULL,
  "targetId" TEXT NOT NULL CHECK ("targetId" <> "actorId"),
  "actorEpoch" UUID NOT NULL,
  "targetEpoch" UUID NOT NULL,
  "reason" VARCHAR(160) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "revokedAt" TIMESTAMP(3)
);
CREATE INDEX "ZoeBuildSupportSession_actorId_idx" ON "ZoeBuildSupportSession"("actorId");
CREATE INDEX "ZoeBuildSupportSession_targetId_idx" ON "ZoeBuildSupportSession"("targetId");
CREATE TABLE "ZoeBuildSupportAudit" (
  "id" TEXT PRIMARY KEY,
  "ticketHash" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "targetId" TEXT NOT NULL,
  "action" VARCHAR(240) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "ZoeBuildSupportAudit_actorId_createdAt_idx" ON "ZoeBuildSupportAudit"("actorId","createdAt");
CREATE INDEX "ZoeBuildSupportAudit_targetId_createdAt_idx" ON "ZoeBuildSupportAudit"("targetId","createdAt");

COMMIT;
