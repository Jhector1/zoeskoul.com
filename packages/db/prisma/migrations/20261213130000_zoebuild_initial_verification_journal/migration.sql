-- Align verification journal admission with authorized revision-zero initial generation.
-- No table layout change, data rewrite, credential change or application DDL.
BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE "BuildResource" IN SHARE ROW EXCLUSIVE MODE;
CREATE OR REPLACE FUNCTION zoebuild_guard_independent_database_resource() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE owner_id text; source_version integer; runtime_id text; migration_id text;
BEGIN
  IF TG_OP='DELETE' THEN
    IF OLD.provider='zoebuild-independent-postgres-v1' THEN RAISE EXCEPTION 'APP_DATABASE_DEPROVISION_REQUIRED'; END IF;
    RETURN OLD;
  END IF;
  IF TG_OP='UPDATE' THEN
    IF OLD.provider='zoebuild-independent-postgres-v1' THEN
      IF (NEW.id,NEW."buildProjectId",NEW.type,NEW.provider,NEW."providerRef",NEW."secretRef",NEW.config::jsonb) IS DISTINCT FROM (OLD.id,OLD."buildProjectId",OLD.type,OLD.provider,OLD."providerRef",OLD."secretRef",OLD.config::jsonb)
        OR NOT (NEW.status=OLD.status OR (OLD.status='provisioning' AND NEW.status='ready') OR (OLD.config::jsonb->>'environment'='verification' AND ((OLD.status='ready' AND NEW.status='deleting') OR (OLD.status='deleting' AND NEW.status='deleted')))) THEN
        RAISE EXCEPTION 'APP_DATABASE_RECONCILIATION_REQUIRED';
      END IF;
    ELSIF NEW.provider='zoebuild-independent-postgres-v1' THEN RAISE EXCEPTION 'APP_DATABASE_JOURNAL_INSERT_REQUIRED';
    ELSE RETURN NEW; END IF;
  END IF;
  IF NEW.provider<>'zoebuild-independent-postgres-v1' THEN RETURN NEW; END IF;
  IF NEW.type<>'database' OR (TG_OP='INSERT' AND NEW.status<>'provisioning')
    OR (NEW.config::jsonb->>'schemaVersion') IS DISTINCT FROM '1'
    OR COALESCE(NEW.config::jsonb->>'environment','') NOT IN ('development','verification','production')
    OR (NEW.config::jsonb->>'environment'='verification' AND (COALESCE(NEW.config::jsonb->>'attemptId','') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' OR COALESCE(NEW.config::jsonb->>'snapshotSha256','') !~ '^[0-9a-f]{64}$' OR COALESCE(NEW.config::jsonb->>'sourceVersion','') !~ '^(0|[1-9][0-9]{0,9})$' OR COALESCE(NEW.config::jsonb->>'expiresAtMs','') !~ '^[1-9][0-9]{12}$'))
    OR (NEW.config::jsonb->>'environment' IN ('development','production') AND NEW.config::jsonb ?| ARRAY['attemptId','snapshotSha256','sourceVersion','expiresAtMs'])
    OR COALESCE(NEW."providerRef",'') !~ '^[a-f0-9]{32}$'
    OR NEW."providerRef" IS DISTINCT FROM (NEW.config::jsonb->>'allocationId')
    OR COALESCE(NEW.config::jsonb->>'clusterSystemId','') !~ '^[0-9]{1,20}$'
    OR COALESCE(NEW."secretRef",'') !~ '^zoebuild-secret:v1:[0-9a-f-]{36}$'
    OR COALESCE(NEW.config::jsonb->>'migrationSecretRef','') !~ '^zoebuild-secret:v1:[0-9a-f-]{36}$'
    OR NEW."secretRef" = (NEW.config::jsonb->>'migrationSecretRef') THEN RAISE EXCEPTION 'APP_DATABASE_JOURNAL_INVALID'; END IF;
  SELECT c."ownerId", c."currentVersion" INTO owner_id, source_version FROM "BuildProject" b JOIN "CodeProject" c ON c.id=b."codeProjectId" WHERE b.id=NEW."buildProjectId" FOR UPDATE OF b,c;
  IF owner_id IS NULL OR owner_id IS DISTINCT FROM (NEW.config::jsonb->>'ownerId') THEN RAISE EXCEPTION 'APP_DATABASE_OWNER_MISMATCH'; END IF;
  IF TG_OP='INSERT' AND NEW.config::jsonb->>'environment'='verification' THEN
    IF jsonb_typeof(NEW.config::jsonb->'sourceVersion') IS DISTINCT FROM 'number' OR jsonb_typeof(NEW.config::jsonb->'expiresAtMs') IS DISTINCT FROM 'number' OR source_version::text IS DISTINCT FROM (NEW.config::jsonb->>'sourceVersion') THEN RAISE EXCEPTION 'APP_DATABASE_VERIFICATION_SCOPE_STALE'; END IF;
  END IF;
  -- Initial drafts have no saved source revision. Admit zero only under the
  -- same server-owned execution and checkpoint lineage as lockedScope().
  IF TG_OP='INSERT' AND NEW.config::jsonb->>'environment'='verification' AND source_version=0 THEN
    IF NOT EXISTS(SELECT 1 FROM "BuildProject" b JOIN "CodeProject" c ON c.id=b."codeProjectId"
      JOIN "BuildRun" r ON r."buildProjectId"=b.id
      JOIN "ZoeBuildAgentCheckpoint" d ON d."buildProjectId"=b.id AND d."userId"=c."ownerId" AND d."operationId"=r.meta->>'operationId'
      WHERE b.id=NEW."buildProjectId" AND b.status='draft' AND b."stackId"='tanstack-start-v1'
      AND c."ownerId"=owner_id AND c."currentVersion"=0 AND c."archivedAt" IS NULL AND c.visibility='private' AND c."scopeKind"='personal' AND c."shareToken" IS NULL AND c."creationRequestKey" ~ '^zb:initial:v1:[0-9a-f-]{36}$'
      AND NOT EXISTS(SELECT 1 FROM "CodeProjectRevision" v WHERE v."projectId"=c.id)
      AND r.operation='ai_edit' AND r.status='running' AND r."errorCode" IS NULL AND r.meta->>'kind'='zoe-agent-execution-v1' AND r.meta->>'userId'=c."ownerId" AND r.meta->>'sourceVersion'='0' AND r.meta->>'operationId'=('zb:edit:'||b.id||':'||substring(c."creationRequestKey" from 15))
      AND d."sourceVersion"=0 AND d.phase='working' AND d."commitOutcome" IS NULL) THEN RAISE EXCEPTION 'APP_DATABASE_VERIFICATION_SCOPE_STALE'; END IF;
  END IF;
  IF TG_OP='INSERT' AND NEW.config::jsonb->>'environment'='production' THEN
    IF source_version<=0 OR NOT EXISTS(SELECT 1 FROM "BuildProject" b JOIN "CodeProject" c ON c.id=b."codeProjectId" JOIN "CodeProjectRevision" v ON v."projectId"=c.id AND v.version=c."currentVersion" WHERE b.id=NEW."buildProjectId" AND b."stackId"='tanstack-start-v1' AND b.status<>'archived' AND c."archivedAt" IS NULL) THEN RAISE EXCEPTION 'APP_DATABASE_PRODUCTION_SCOPE_STALE'; END IF;
  END IF;
  runtime_id := substring(NEW."secretRef" FROM 20);
  migration_id := substring(NEW.config::jsonb->>'migrationSecretRef' FROM 20);
  -- Lock vault rows to prevent concurrent deletion before the journal commits.
  PERFORM id FROM "BuildSecret" WHERE id IN (runtime_id,migration_id) AND "buildProjectId"=NEW."buildProjectId" ORDER BY id FOR UPDATE;
  IF (SELECT count(*) FROM "BuildSecret" WHERE id IN (runtime_id,migration_id) AND "buildProjectId"=NEW."buildProjectId")<>2 THEN RAISE EXCEPTION 'APP_DATABASE_VAULT_REQUIRED'; END IF;
  RETURN NEW;
END;
$$;
COMMIT;
