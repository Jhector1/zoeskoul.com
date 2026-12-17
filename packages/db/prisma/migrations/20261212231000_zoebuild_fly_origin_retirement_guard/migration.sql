-- Platform journal only. Separate migration after the preview_origin enum addition.
-- Fail closed until a verified provider retirement protocol is installed.
BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE "BuildResource" IN SHARE ROW EXCLUSIVE MODE;
CREATE FUNCTION zoebuild_guard_fly_preview_resource() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.provider = 'zoebuild-fly-preview-v1' THEN
      RAISE EXCEPTION 'FLY_PREVIEW_REMOTE_RETIREMENT_REQUIRED';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD.provider = 'zoebuild-fly-preview-v1' THEN
      IF (NEW.id, NEW."buildProjectId", NEW.type, NEW.provider, NEW."secretRef")
           IS DISTINCT FROM (OLD.id, OLD."buildProjectId", OLD.type, OLD.provider, OLD."secretRef")
         OR (OLD."providerRef" IS NOT NULL AND NEW."providerRef" IS DISTINCT FROM OLD."providerRef")
         OR (OLD.config::jsonb->>'appReceiptId' IS NOT NULL AND NEW.config::jsonb->>'appReceiptId' IS DISTINCT FROM OLD.config::jsonb->>'appReceiptId')
         OR (OLD.config::jsonb->>'appNumericId' IS NOT NULL AND NEW.config::jsonb->>'appNumericId' IS DISTINCT FROM OLD.config::jsonb->>'appNumericId')
         OR (NEW.config::jsonb->>'operationId', NEW.config::jsonb->>'hostname', NEW.config::jsonb->>'organizationId', NEW.config::jsonb->>'organizationSlug')
           IS DISTINCT FROM (OLD.config::jsonb->>'operationId', OLD.config::jsonb->>'hostname', OLD.config::jsonb->>'organizationId', OLD.config::jsonb->>'organizationSlug')
         OR NOT (NEW.status = OLD.status OR (OLD.status = 'provisioning' AND NEW.status = 'ready') OR (OLD.status IN ('provisioning','ready') AND NEW.status = 'deleting')) THEN
        RAISE EXCEPTION 'FLY_PREVIEW_RESOURCE_IDENTITY_IMMUTABLE';
      END IF;
    ELSIF NEW.provider = 'zoebuild-fly-preview-v1' THEN
      RAISE EXCEPTION 'FLY_PREVIEW_RESOURCE_INSERT_REQUIRED';
    END IF;
  END IF;
  IF NEW.provider <> 'zoebuild-fly-preview-v1' THEN RETURN NEW; END IF;
  IF NEW.type::text <> 'preview_origin' OR (TG_OP = 'INSERT' AND NEW.status <> 'provisioning')
     OR NEW.config::jsonb->>'schemaVersion' IS DISTINCT FROM '1'
     OR COALESCE(NEW.config::jsonb->>'hostname','') !~ '^p-[a-z2-7]{2,50}-[a-f0-9]{10}[.]fly[.]dev$'
     OR COALESCE(NEW.config::jsonb->>'operationId','') !~ '^[a-f0-9-]{36}$'
     OR COALESCE(NEW.config::jsonb->>'organizationId','') !~ '^[1-9][0-9]{0,15}$'
     OR COALESCE(NEW."secretRef",'') !~ '^zoebuild-secret:v1:[a-f0-9-]{36}$'
     OR (NEW.config::jsonb->>'phase' IS DISTINCT FROM 'app' AND (COALESCE(NEW.config::jsonb->>'appReceiptId','') !~ '^[a-zA-Z0-9_-]{1,128}$' OR NEW.config::jsonb->>'appReceiptId' = split_part(NEW.config::jsonb->>'hostname','.',1)))
     OR (NEW.config::jsonb->>'phase' = 'app' AND NEW.config::jsonb->>'appReceiptId' IS NOT NULL)
     OR (NEW."providerRef" IS NOT NULL AND NEW."providerRef" IS DISTINCT FROM NEW.config::jsonb->>'appReceiptId')
     OR (NEW."providerRef" IS NOT NULL AND COALESCE(NEW.config::jsonb->>'appNumericId','') !~ '^[1-9][0-9]{0,15}$')
     OR (NEW.status = 'ready' AND (NEW."providerRef" IS NULL OR NEW.config::jsonb->>'phase' IS DISTINCT FROM 'proof' OR COALESCE(NEW.config::jsonb->>'machineId','') !~ '^[a-z0-9]{1,128}$')) THEN
    RAISE EXCEPTION 'FLY_PREVIEW_RESOURCE_JOURNAL_INVALID';
  END IF;
  PERFORM 1 FROM "BuildSecret" WHERE id = substring(NEW."secretRef" FROM 20) AND "buildProjectId" = NEW."buildProjectId" FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'FLY_PREVIEW_RESOURCE_VAULT_REQUIRED'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "BuildResource_fly_preview_retirement_guard" BEFORE INSERT OR UPDATE OR DELETE ON "BuildResource"
  FOR EACH ROW EXECUTE FUNCTION zoebuild_guard_fly_preview_resource();
CREATE FUNCTION zoebuild_guard_fly_preview_secret() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS(SELECT 1 FROM "BuildResource" WHERE provider = 'zoebuild-fly-preview-v1' AND "buildProjectId" = OLD."buildProjectId" AND "secretRef" = 'zoebuild-secret:v1:' || OLD.id) THEN
    RAISE EXCEPTION 'FLY_PREVIEW_REMOTE_RETIREMENT_REQUIRED';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "BuildSecret_fly_preview_retirement_guard" BEFORE UPDATE OR DELETE ON "BuildSecret"
  FOR EACH ROW EXECUTE FUNCTION zoebuild_guard_fly_preview_secret();
COMMIT;
