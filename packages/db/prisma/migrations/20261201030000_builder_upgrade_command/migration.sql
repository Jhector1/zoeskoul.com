BEGIN;
CREATE TABLE "PlatformBuilderUpgradeCommand" (
  "originalInvoiceId" VARCHAR(160) PRIMARY KEY REFERENCES "PlatformBuilderPeriodPayment"("invoiceId") ON DELETE RESTRICT ON UPDATE CASCADE,
  "itemId" VARCHAR(160) NOT NULL CHECK ("itemId" ~ '^si_[A-Za-z0-9_]+$'),
  "productId" VARCHAR(160) NOT NULL CHECK ("productId" ~ '^prod_[A-Za-z0-9_]+$'),
  "targetPriceId" VARCHAR(160) NOT NULL CHECK ("targetPriceId" ~ '^price_[A-Za-z0-9_]+$'),
  "prorationDate" TIMESTAMP(3) NOT NULL,
  "amountMinor" BIGINT NOT NULL CHECK ("amountMinor" > 0),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TRIGGER builder_upgrade_command_immutable BEFORE UPDATE OR DELETE ON "PlatformBuilderUpgradeCommand"
FOR EACH ROW EXECUTE FUNCTION reject_builder_upgrade_payment_mutation();
COMMIT;
