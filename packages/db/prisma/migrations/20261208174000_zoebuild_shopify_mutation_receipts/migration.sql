-- Additive platform metadata only. No existing data changes.
CREATE TABLE "BuildShopifyMutationReceipt" (
  "id" varchar(64) PRIMARY KEY,
  "buildProjectId" text NOT NULL,
  "storeId" text NOT NULL,
  "actorUserId" varchar(128) NOT NULL,
  "binding" varchar(64) NOT NULL,
  "requestSha256" varchar(64) NOT NULL,
  "method" varchar(32) NOT NULL,
  "state" varchar(16) NOT NULL,
  "result" jsonb,
  "createdAt" timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completedAt" timestamptz(3),
  CONSTRAINT "BuildShopifyMutationReceipt_buildProjectId_fkey" FOREIGN KEY ("buildProjectId") REFERENCES "BuildProject"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "zoebuild_shopify_receipt_digest_check" CHECK ("id" ~ '^[0-9a-f]{64}$' AND "binding" ~ '^[0-9a-f]{64}$' AND "requestSha256" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "zoebuild_shopify_receipt_method_check" CHECK ("method" IN ('definitions.create','entries.create','entries.update','productMetafields.set','files.publish')),
  CONSTRAINT "zoebuild_shopify_receipt_state_check" CHECK (
    ("state" = 'dispatching' AND "completedAt" IS NULL AND "result" IS NULL) OR
    ("state" = 'confirmed' AND "completedAt" IS NOT NULL AND "result" IS NOT NULL AND jsonb_typeof("result") = 'object') OR
    ("state" = 'uncertain' AND "completedAt" IS NOT NULL AND "result" IS NULL)
  )
);
CREATE INDEX "zoebuild_shopify_receipt_project_idx" ON "BuildShopifyMutationReceipt" ("buildProjectId", "createdAt");
