BEGIN;
CREATE TABLE "PlatformBuilderPaymentRiskBarrier" (
  "paymentIntentId" VARCHAR(160) PRIMARY KEY CHECK ("paymentIntentId" ~ '^pi_[A-Za-z0-9_]+$'),
  "chargeId" VARCHAR(160) NOT NULL CHECK ("chargeId" ~ '^ch_[A-Za-z0-9_]+$'),
  "stripeEventId" VARCHAR(160) NOT NULL CHECK ("stripeEventId" ~ '^evt_[A-Za-z0-9_]+$'),
  "kind" VARCHAR(16) NOT NULL CHECK ("kind" IN ('refund', 'dispute')),
  "observedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE FUNCTION reject_builder_payment_risk_barrier_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Builder payment risk barrier cannot be modified or deleted';
END;
$$;
CREATE TRIGGER builder_payment_risk_barrier_immutable BEFORE UPDATE OR DELETE ON "PlatformBuilderPaymentRiskBarrier"
FOR EACH ROW EXECUTE FUNCTION reject_builder_payment_risk_barrier_mutation();
COMMIT;
