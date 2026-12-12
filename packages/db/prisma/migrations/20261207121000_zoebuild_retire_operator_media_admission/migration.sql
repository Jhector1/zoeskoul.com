-- V1: reject new operator-funded jobs without rewriting historical rows.
BEGIN;
CREATE FUNCTION "zoebuild_require_credit_media_insert"() RETURNS trigger
LANGUAGE plpgsql AS $body$
BEGIN
  IF NEW."funding" IS DISTINCT FROM 'credit-metered' THEN
    RAISE EXCEPTION 'MEDIA_OPERATOR_FUNDING_RETIRED';
  END IF;
  RETURN NEW;
END;
$body$;
CREATE TRIGGER "BuildMediaGenerationJob_require_credit_insert"
  BEFORE INSERT ON "BuildMediaGenerationJob"
  FOR EACH ROW EXECUTE FUNCTION "zoebuild_require_credit_media_insert"();
COMMIT;
