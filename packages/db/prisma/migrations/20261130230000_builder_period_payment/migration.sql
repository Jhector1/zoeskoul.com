BEGIN;
CREATE TABLE "PlatformBuilderPeriodPayment" (
  "lotId" TEXT PRIMARY KEY REFERENCES "AiCreditLot"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "invoiceId" VARCHAR(160) NOT NULL UNIQUE CHECK ("invoiceId" ~ '^in_[A-Za-z0-9_]+$'),
  "invoicePaymentId" VARCHAR(160) NOT NULL UNIQUE CHECK ("invoicePaymentId" ~ '^inpay_[A-Za-z0-9_]+$'),
  "paymentIntentId" VARCHAR(160) NOT NULL UNIQUE CHECK ("paymentIntentId" ~ '^pi_[A-Za-z0-9_]+$'),
  "chargeId" VARCHAR(160) NOT NULL UNIQUE CHECK ("chargeId" ~ '^ch_[A-Za-z0-9_]+$'),
  "subscriptionId" VARCHAR(160) NOT NULL CHECK ("subscriptionId" ~ '^sub_[A-Za-z0-9_]+$'),
  "customerId" VARCHAR(160) NOT NULL CHECK ("customerId" ~ '^cus_[A-Za-z0-9_]+$'),
  "priceId" VARCHAR(160) NOT NULL CHECK ("priceId" ~ '^price_[A-Za-z0-9_]+$'),
  "periodStart" TIMESTAMP(3) NOT NULL,
  "periodEnd" TIMESTAMP(3) NOT NULL CHECK ("periodEnd" > "periodStart"),
  "amountMinor" BIGINT NOT NULL CHECK ("amountMinor" > 0),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PlatformBuilderPeriodPayment_subscriptionId_periodStart_key" UNIQUE ("subscriptionId", "periodStart")
);
CREATE FUNCTION reject_builder_period_payment_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Builder period payment evidence cannot be modified or deleted';
END;
$$;
CREATE TRIGGER builder_period_payment_immutable BEFORE UPDATE OR DELETE ON "PlatformBuilderPeriodPayment"
FOR EACH ROW EXECUTE FUNCTION reject_builder_period_payment_mutation();
COMMIT;
