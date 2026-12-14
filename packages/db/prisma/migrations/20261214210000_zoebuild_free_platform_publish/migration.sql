-- Owner-approved V1: platform-address publishing for Free, not custom domains.
-- Preserve the current immutable revision and every unrelated policy switch.
BEGIN;
SET LOCAL lock_timeout = '5s';
DO $$
DECLARE old_id text; old_config jsonb; next_config jsonb;
BEGIN
  SELECT h."revisionId", r.configuration INTO STRICT old_id, old_config
    FROM "PlatformCapabilityPolicyHead" h JOIN "PlatformCapabilityPolicyRevision" r
      ON r.product=h.product AND r.id=h."revisionId"
    WHERE h.product='builder_ai' FOR UPDATE OF h;
  IF old_config->'plans'->'free'->'publish' IS NULL OR old_config->'plans'->'free'->'custom_domain' IS NULL THEN
    RAISE EXCEPTION 'Builder capability configuration missing required Free switches';
  END IF;
  next_config := jsonb_set(jsonb_set(old_config, '{plans,free,publish}', 'true'::jsonb, false), '{plans,free,custom_domain}', 'false'::jsonb, false);
  INSERT INTO "PlatformCapabilityPolicyRevision" (id,product,configuration,"publishedBy")
    VALUES ('builder-v1-free-platform-publish-20261214','builder_ai',next_config,'migration:20261214210000');
  UPDATE "PlatformCapabilityPolicyHead" SET "revisionId"='builder-v1-free-platform-publish-20261214'
    WHERE product='builder_ai' AND "revisionId"=old_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Builder capability head changed'; END IF;
END $$;
COMMIT;
