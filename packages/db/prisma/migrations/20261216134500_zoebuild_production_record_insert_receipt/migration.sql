-- Platform operation metadata only. Never execute against a customer application database.
CREATE TABLE "BuildProductionRecordInsertReceipt" (
  "id" VARCHAR(64) NOT NULL PRIMARY KEY,
  "buildProjectId" TEXT NOT NULL REFERENCES "BuildProject"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "actorUserId" VARCHAR(128) NOT NULL,
  "binding" VARCHAR(64) NOT NULL,
  "requestMac" VARCHAR(64) NOT NULL,
  "state" VARCHAR(16) NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completedAt" TIMESTAMPTZ(3),
  CONSTRAINT "zoebuild_prod_insert_receipt_state_check" CHECK (
    ("state"='dispatching' AND "completedAt" IS NULL) OR ("state"='succeeded' AND "completedAt" IS NOT NULL)
  )
);
CREATE INDEX "zoebuild_prod_insert_receipt_project_idx" ON "BuildProductionRecordInsertReceipt"("buildProjectId", "state");
