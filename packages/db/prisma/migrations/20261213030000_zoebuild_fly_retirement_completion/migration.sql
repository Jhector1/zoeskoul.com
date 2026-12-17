-- Extend the already-applied retirement guard; do not edit its migration.
-- This validates the worker's journal evidence, not a direct provider attestation.
BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE "BuildResource" IN SHARE ROW EXCLUSIVE MODE;
CREATE FUNCTION zoebuild_fly_retirement_evidence(c jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  IF c IS NULL OR c->>'retirementPhase' IS DISTINCT FROM 'remote-absent'
     OR COALESCE(c->>'retirementOperationId','') !~ '^[a-f0-9-]{36}$'
     OR jsonb_typeof(c->'retirementAbsentSince') IS DISTINCT FROM 'number'
     OR jsonb_typeof(c->'retirementObservedAt') IS DISTINCT FROM 'number'
     OR COALESCE(c->>'retirementAbsentSince','') !~ '^[0-9]{1,16}$'
     OR COALESCE(c->>'retirementObservedAt','') !~ '^[0-9]{1,16}$' THEN RETURN false; END IF;
  RETURN (c->>'retirementObservedAt')::numeric <= 9007199254740991
     AND (c->>'retirementObservedAt')::numeric - (c->>'retirementAbsentSince')::numeric >= 30000;
END;
$$;
CREATE OR REPLACE FUNCTION zoebuild_guard_fly_preview_resource() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.provider = 'zoebuild-fly-preview-v1' AND NOT (OLD.status = 'deleted' AND OLD."secretRef" IS NULL AND zoebuild_fly_retirement_evidence(OLD.config::jsonb)) THEN
      RAISE EXCEPTION 'FLY_PREVIEW_REMOTE_RETIREMENT_REQUIRED';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD.provider = 'zoebuild-fly-preview-v1' THEN
      IF (NEW.id, NEW."buildProjectId", NEW.type, NEW.provider)
           IS DISTINCT FROM (OLD.id, OLD."buildProjectId", OLD.type, OLD.provider)
         OR (OLD."providerRef" IS NOT NULL AND NEW."providerRef" IS DISTINCT FROM OLD."providerRef")
         OR (OLD.config::jsonb->>'appReceiptId' IS NOT NULL AND NEW.config::jsonb->>'appReceiptId' IS DISTINCT FROM OLD.config::jsonb->>'appReceiptId')
         OR (OLD.config::jsonb->>'appNumericId' IS NOT NULL AND NEW.config::jsonb->>'appNumericId' IS DISTINCT FROM OLD.config::jsonb->>'appNumericId')
         OR (NEW.config::jsonb->>'operationId', NEW.config::jsonb->>'hostname', NEW.config::jsonb->>'organizationId', NEW.config::jsonb->>'organizationSlug')
           IS DISTINCT FROM (OLD.config::jsonb->>'operationId', OLD.config::jsonb->>'hostname', OLD.config::jsonb->>'organizationId', OLD.config::jsonb->>'organizationSlug')
         OR (OLD.config::jsonb->>'retirementOperationId' IS NOT NULL AND NEW.config::jsonb->>'retirementOperationId' IS DISTINCT FROM OLD.config::jsonb->>'retirementOperationId')
         OR NOT (NEW.status = OLD.status OR (OLD.status = 'provisioning' AND NEW.status = 'ready') OR (OLD.status IN ('provisioning','ready') AND NEW.status = 'deleting') OR (OLD.status = 'deleting' AND NEW.status = 'deleted')) THEN
        RAISE EXCEPTION 'FLY_PREVIEW_RESOURCE_IDENTITY_IMMUTABLE';
      END IF;
      IF OLD.status = 'deleted' THEN
        IF NEW IS DISTINCT FROM OLD THEN RAISE EXCEPTION 'FLY_PREVIEW_RESOURCE_IDENTITY_IMMUTABLE'; END IF;
        RETURN NEW;
      END IF;
      IF NEW.status = 'deleted' THEN
        -- The worker must first checkpoint the remote absence evidence. Only
        -- this transition may clear the vault reference; all other fields are
        -- retained, except transient scheduling/lease metadata.
        IF OLD.status <> 'deleting' OR OLD."secretRef" IS NULL OR NEW."secretRef" IS NOT NULL
          OR NEW.region IS DISTINCT FROM OLD.region OR OLD."providerRef" IS NULL OR NOT zoebuild_fly_retirement_evidence(OLD.config::jsonb)
          OR NEW.config::jsonb IS DISTINCT FROM (OLD.config::jsonb - 'lease' - 'leaseUntil' - 'nextAt') THEN
          RAISE EXCEPTION 'FLY_PREVIEW_REMOTE_RETIREMENT_REQUIRED';
        END IF;
        RETURN NEW;
      END IF;
      IF NEW."secretRef" IS DISTINCT FROM OLD."secretRef" THEN
        RAISE EXCEPTION 'FLY_PREVIEW_RESOURCE_IDENTITY_IMMUTABLE';
      END IF;
      IF OLD.status = 'deleting' OR NEW.status = 'deleting' THEN
        IF NEW.region IS DISTINCT FROM OLD.region OR
           (NEW.config::jsonb - ARRAY['lease','leaseUntil','nextAt','retirementOperationId','retirementPhase','retirementAbsentSince','retirementObservedAt','retirementAttemptedAt'])
           IS DISTINCT FROM
           (OLD.config::jsonb - ARRAY['lease','leaseUntil','nextAt','retirementOperationId','retirementPhase','retirementAbsentSince','retirementObservedAt','retirementAttemptedAt']) THEN
          RAISE EXCEPTION 'FLY_PREVIEW_RESOURCE_IDENTITY_IMMUTABLE';
        END IF;
      END IF;
      IF OLD.status <> 'deleting' AND NEW.status = 'deleting' THEN
        IF OLD."providerRef" IS NULL OR OLD.config::jsonb->>'phase' = 'machine-pending'
           OR NEW.config::jsonb->>'retirementPhase' IS DISTINCT FROM 'requested'
           OR NEW.config::jsonb ?| ARRAY['retirementAbsentSince','retirementObservedAt','retirementAttemptedAt'] THEN
          RAISE EXCEPTION 'FLY_PREVIEW_RESOURCE_JOURNAL_INVALID';
        END IF;
      END IF;
      IF OLD.status = 'deleting' AND OLD.config::jsonb->>'retirementPhase' = 'remote-absent' AND
         (NEW.config::jsonb->>'retirementPhase' IS DISTINCT FROM 'remote-absent'
          OR NEW.config::jsonb->>'retirementAbsentSince' IS DISTINCT FROM OLD.config::jsonb->>'retirementAbsentSince') THEN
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
  IF NEW.status = 'deleting' THEN
    IF NEW."providerRef" IS NULL
      OR COALESCE(NEW.config::jsonb->>'retirementOperationId','') !~ '^[a-f0-9-]{36}$'
      OR COALESCE(NEW.config::jsonb->>'retirementPhase','') NOT IN ('requested','delete-sent','remote-absent')
      OR (NEW.config::jsonb->>'retirementPhase' = 'remote-absent' AND NOT zoebuild_fly_retirement_evidence(NEW.config::jsonb))
      OR (NEW.config::jsonb->>'retirementPhase' <> 'remote-absent' AND NEW.config::jsonb ? 'retirementObservedAt') THEN
      RAISE EXCEPTION 'FLY_PREVIEW_RESOURCE_JOURNAL_INVALID';
    END IF;
    IF NEW.config::jsonb->>'retirementPhase' = 'remote-absent' AND
       (OLD.config::jsonb->>'retirementAbsentSince' IS NULL OR NEW.config::jsonb->>'retirementAbsentSince' IS DISTINCT FROM OLD.config::jsonb->>'retirementAbsentSince') THEN
      RAISE EXCEPTION 'FLY_PREVIEW_REMOTE_RETIREMENT_REQUIRED';
    END IF;
  ELSIF NEW.config::jsonb ?| ARRAY['retirementOperationId','retirementPhase','retirementAbsentSince','retirementObservedAt','retirementAttemptedAt'] THEN
    RAISE EXCEPTION 'FLY_PREVIEW_RESOURCE_JOURNAL_INVALID';
  END IF;
  PERFORM 1 FROM "BuildSecret" WHERE id = substring(NEW."secretRef" FROM 20) AND "buildProjectId" = NEW."buildProjectId" FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'FLY_PREVIEW_RESOURCE_VAULT_REQUIRED'; END IF;
  RETURN NEW;
END;
$$;
COMMIT;
