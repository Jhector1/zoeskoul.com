-- Extend the existing platform-only journal. Keep all old receipt identities.
ALTER TABLE "BuildProductionRecordInsertReceipt"
  DROP CONSTRAINT "zoebuild_prod_insert_receipt_state_check",
  ADD CONSTRAINT "zoebuild_prod_insert_receipt_state_check" CHECK (
    ("state"='dispatching' AND "completedAt" IS NULL) OR
    ("state" IN ('succeeded','rolled_back') AND "completedAt" IS NOT NULL)
  );
