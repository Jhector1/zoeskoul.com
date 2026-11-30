-- Additive terminal video diagnostics. Existing jobs retain their state and quota slot.
ALTER TABLE "BuildMediaGenerationJob" ADD COLUMN "failureCode" VARCHAR(32);
ALTER TABLE "BuildMediaGenerationJob" ADD CONSTRAINT "BuildMediaGenerationJob_failure_code_check" CHECK (
  "failureCode" IS NULL OR ("kind" = 'video' AND "state" = 'failed' AND "failureCode" IN (
    'provider_failed','provider_cancelled','resource_exhausted','invalid_request','permission_denied','provider_unavailable'
  ))
);
