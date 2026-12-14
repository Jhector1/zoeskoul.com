-- V1: independent application database eligibility for every plan.
-- Quota, owner, runtime admission and the global capability switches remain authoritative.
BEGIN;
SET LOCAL lock_timeout = '5s';
DO $$
DECLARE old_id text; old_config jsonb; next_config jsonb;
BEGIN
  SELECT h."revisionId", r.configuration INTO STRICT old_id, old_config
    FROM "PlatformCapabilityPolicyHead" h JOIN "PlatformCapabilityPolicyRevision" r
      ON r.product=h.product AND r.id=h."revisionId"
    WHERE h.product='builder_ai' FOR UPDATE OF h;
  IF old_config->'plans'->'free'->'database' IS NULL OR old_config->'plans'->'basic'->'database' IS NULL THEN
    RAISE EXCEPTION 'Builder capability configuration missing required database switches';
  END IF;
  next_config := jsonb_set(jsonb_set(old_config, '{plans,free,database}', 'true'::jsonb, false), '{plans,basic,database}', 'true'::jsonb, false);
  INSERT INTO "PlatformCapabilityPolicyRevision" (id,product,configuration,"publishedBy")
    VALUES ('builder-v1-database-access-20261214','builder_ai',next_config,'migration:20261214220000');
  UPDATE "PlatformCapabilityPolicyHead" SET "revisionId"='builder-v1-database-access-20261214'
    WHERE product='builder_ai' AND "revisionId"=old_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Builder capability head changed'; END IF;
END $$;
COMMIT;
