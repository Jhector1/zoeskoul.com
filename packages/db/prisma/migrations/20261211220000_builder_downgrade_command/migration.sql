BEGIN;
CREATE TABLE "PlatformBuilderDowngradeCommand" (
  "originalInvoiceId" VARCHAR(160) PRIMARY KEY REFERENCES "PlatformBuilderPeriodPayment"("invoiceId") ON DELETE RESTRICT ON UPDATE CASCADE,
  "latestInvoiceId" VARCHAR(160) NOT NULL CHECK ("latestInvoiceId" ~ '^in_[A-Za-z0-9_]+$'),
  "itemId" VARCHAR(160) NOT NULL CHECK ("itemId" ~ '^si_[A-Za-z0-9_]+$'),
  "currentPriceId" VARCHAR(160) NOT NULL CHECK ("currentPriceId" ~ '^price_[A-Za-z0-9_]+$'),
  "targetPriceId" VARCHAR(160) NOT NULL CHECK ("targetPriceId" ~ '^price_[A-Za-z0-9_]+$' AND "targetPriceId" <> "currentPriceId"),
  "revisionId" VARCHAR(64) NOT NULL CHECK ("revisionId" ~ '^[a-f0-9]{64}$'),
  "targetAmountMinor" BIGINT NOT NULL CHECK ("targetAmountMinor" > 0),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TRIGGER builder_downgrade_command_immutable BEFORE UPDATE OR DELETE ON "PlatformBuilderDowngradeCommand"
FOR EACH ROW EXECUTE FUNCTION reject_builder_upgrade_payment_mutation();
COMMIT;
