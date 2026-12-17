-- Bind each credit-funded job to its owner's unique canonical reservation.
-- Keep the original lifecycle, quota, provider and polling checks intact.
BEGIN;
ALTER TABLE "BuildMediaGenerationJob" ADD COLUMN "creditReservationId" TEXT;
CREATE UNIQUE INDEX "AiCreditReservation_id_userId_key" ON "AiCreditReservation"("id", "userId");
CREATE UNIQUE INDEX "BuildMediaGenerationJob_credit_reservation_owner_key"
  ON "BuildMediaGenerationJob"("creditReservationId", "ownerId");
ALTER TABLE "BuildMediaGenerationJob" ADD CONSTRAINT "BuildMediaGenerationJob_credit_reservation_fkey"
  FOREIGN KEY ("creditReservationId", "ownerId") REFERENCES "AiCreditReservation"("id", "userId")
  ON DELETE RESTRICT ON UPDATE RESTRICT;
-- The earlier migration capture omits part of the lifecycle expression.
-- Extend exactly the funding comparison in the actual installed CHECK; refuse
-- unfamiliar definitions instead of reconstructing or weakening other checks.
DO $migration$
DECLARE
  original text;
  needle constant text := '= ''operator-pilot''::text';
  replacement constant text := '= ANY (ARRAY[''operator-pilot''::text, ''credit-metered''::text])';
BEGIN
  SELECT pg_get_constraintdef(oid) INTO STRICT original FROM pg_constraint
  WHERE conrelid = '"BuildMediaGenerationJob"'::regclass
    AND conname = 'BuildMediaGenerationJob_pilot_check' AND contype = 'c' AND convalidated;
  IF length(original) - length(replace(original, needle, '')) <> length(needle)
    OR position('dailySlot' in original) = 0 OR position('pollAttempts' in original) = 0 THEN
    RAISE EXCEPTION 'MEDIA_FUNDING_BASELINE_UNEXPECTED';
  END IF;
  ALTER TABLE "BuildMediaGenerationJob" DROP CONSTRAINT "BuildMediaGenerationJob_pilot_check";
  EXECUTE 'ALTER TABLE "BuildMediaGenerationJob" ADD CONSTRAINT "BuildMediaGenerationJob_pilot_check" ' || replace(original, needle, replacement);
END;
$migration$;
ALTER TABLE "BuildMediaGenerationJob" ADD CONSTRAINT "BuildMediaGenerationJob_credit_binding_check" CHECK (
  ("funding" = 'operator-pilot' AND "creditReservationId" IS NULL) OR
  ("funding" = 'credit-metered' AND "creditReservationId" IS NOT NULL)
);
CREATE FUNCTION "zoebuild_protect_media_credit_binding"() RETURNS trigger LANGUAGE plpgsql AS $body$
DECLARE
  reservation_status text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."funding" = 'credit-metered' THEN RAISE EXCEPTION 'MEDIA_CREDIT_BINDING_IMMUTABLE'; END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF (NEW."funding", NEW."creditReservationId") IS DISTINCT FROM (OLD."funding", OLD."creditReservationId") OR
      (OLD."funding" = 'credit-metered' AND
       (NEW."id", NEW."ownerId", NEW."buildProjectId", NEW."kind", NEW."providerId", NEW."modelId", NEW."requestSha256", NEW."assetId", NEW."videoAspectRatio", NEW."videoDurationSeconds", NEW."utcDay", NEW."dailySlot") IS DISTINCT FROM
       (OLD."id", OLD."ownerId", OLD."buildProjectId", OLD."kind", OLD."providerId", OLD."modelId", OLD."requestSha256", OLD."assetId", OLD."videoAspectRatio", OLD."videoDurationSeconds", OLD."utcDay", OLD."dailySlot")) THEN
      RAISE EXCEPTION 'MEDIA_CREDIT_BINDING_IMMUTABLE';
    END IF;
  END IF;
  IF NEW."funding" = 'credit-metered' THEN
    SELECT "status"::text INTO reservation_status FROM "AiCreditReservation"
      WHERE "id" = NEW."creditReservationId" AND "userId" = NEW."ownerId";
    IF reservation_status IS NULL THEN RAISE EXCEPTION 'MEDIA_CREDIT_OWNER_MISMATCH'; END IF;
    IF TG_OP = 'INSERT' AND (reservation_status <> 'reserved' OR NEW."state" <> 'dispatching') THEN
      RAISE EXCEPTION 'MEDIA_CREDIT_RESERVATION_REQUIRED';
    END IF;
    IF NEW."state" = 'completed' AND reservation_status <> 'settled' THEN
      RAISE EXCEPTION 'MEDIA_CREDIT_SETTLEMENT_REQUIRED';
    END IF;
  END IF;
  RETURN NEW;
END;
$body$;
CREATE TRIGGER "BuildMediaGenerationJob_credit_binding_guard"
  BEFORE INSERT OR UPDATE OR DELETE ON "BuildMediaGenerationJob"
  FOR EACH ROW EXECUTE FUNCTION "zoebuild_protect_media_credit_binding"();
COMMIT;
