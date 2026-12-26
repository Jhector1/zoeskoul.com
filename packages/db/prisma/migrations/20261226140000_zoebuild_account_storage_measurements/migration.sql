-- Unobserved resources remain distinguishable from verified empty inventory.
ALTER TABLE "PlatformResourceAccount"
  ADD COLUMN "previewBytes" BIGINT,
  ADD COLUMN "previewPendingBytes" BIGINT,
  ADD COLUMN "previewObservedAt" TIMESTAMP(3),
  ADD COLUMN "applicationDatabaseBytes" BIGINT,
  ADD COLUMN "applicationObservedAt" TIMESTAMP(3),
  ADD CONSTRAINT "PlatformResourceAccount_retained_bytes" CHECK (
    "previewBytes" >= 0 AND "previewPendingBytes" >= 0 AND "applicationDatabaseBytes" >= 0
  );
