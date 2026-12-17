BEGIN;
CREATE TABLE "PlatformBuilderUpgradePayment" (
  "lotId" TEXT PRIMARY KEY REFERENCES "AiCreditLot"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "originalInvoiceId" VARCHAR(160) NOT NULL UNIQUE REFERENCES "PlatformBuilderPeriodPayment"("invoiceId") ON DELETE RESTRICT ON UPDATE CASCADE,
  "invoiceId" VARCHAR(160) NOT NULL UNIQUE CHECK ("invoiceId" ~ '^in_[A-Za-z0-9_]+$' AND "invoiceId" <> "originalInvoiceId"),
  "invoicePaymentId" VARCHAR(160) NOT NULL UNIQUE CHECK ("invoicePaymentId" ~ '^inpay_[A-Za-z0-9_]+$'),
  "paymentIntentId" VARCHAR(160) NOT NULL UNIQUE CHECK ("paymentIntentId" ~ '^pi_[A-Za-z0-9_]+$'),
  "chargeId" VARCHAR(160) NOT NULL UNIQUE CHECK ("chargeId" ~ '^ch_[A-Za-z0-9_]+$'),
  "itemId" VARCHAR(160) NOT NULL CHECK ("itemId" ~ '^si_[A-Za-z0-9_]+$'),
  "targetPriceId" VARCHAR(160) NOT NULL CHECK ("targetPriceId" ~ '^price_[A-Za-z0-9_]+$'),
  "prorationDate" TIMESTAMP(3) NOT NULL,
  "amountMinor" BIGINT NOT NULL CHECK ("amountMinor" > 0),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE FUNCTION reject_builder_upgrade_payment_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Builder upgrade payment evidence cannot be modified or deleted';
END;
$$;
CREATE TRIGGER builder_upgrade_payment_immutable BEFORE UPDATE OR DELETE ON "PlatformBuilderUpgradePayment"
FOR EACH ROW EXECUTE FUNCTION reject_builder_upgrade_payment_mutation();
COMMIT;
