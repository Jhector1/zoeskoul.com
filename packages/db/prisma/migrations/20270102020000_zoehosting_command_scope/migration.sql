-- Dedicated Hosting logins must not use their shared BuildRun grants to
-- modify unrelated generation, billing, preview, or development journals.
-- Existing Build/Runner sessions keep their established behavior. This is
-- defense in depth, not tenant RLS or permission to activate private mode.
BEGIN;
SET LOCAL lock_timeout='10s';
CREATE FUNCTION public.hosting_guard_command_write() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE api boolean; v_admission_lane text; owner_id text; attempt text; expected_id text; resource_id text;
BEGIN
 IF session_user NOT IN ('zoehosting_api','zoehosting_worker') THEN
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
 END IF;
 api := session_user='zoehosting_api';
 v_admission_lane := CASE WHEN api THEN 'private-api' ELSE 'private-worker' END;
 -- Role-wide durable admission proof; the application owns exact tickets.
 -- Closing the gate does not interrupt already admitted operations.
 IF TG_OP='DELETE' OR NOT EXISTS(SELECT 1 FROM public."ZoeHostingAdmission" t WHERE t.actor=session_user AND t.lane=v_admission_lane) THEN
  RAISE EXCEPTION 'HOSTING_COMMAND_SCOPE_DENIED';
 END IF;
 IF TG_OP='UPDATE' THEN
  IF (NEW.id,NEW."buildProjectId",NEW.provider,NEW.operation,NEW.model,NEW."createdAt") IS DISTINCT FROM
     (OLD.id,OLD."buildProjectId",OLD.provider,OLD.operation,OLD.model,OLD."createdAt") OR
     (NEW.meta->>'ownerId') IS DISTINCT FROM (OLD.meta->>'ownerId') OR
     OLD.provider='zoebuild-hosted-publication-command-history-v1' THEN
   RAISE EXCEPTION 'HOSTING_COMMAND_SCOPE_DENIED';
  END IF;
 END IF;
 SELECT c."ownerId" INTO owner_id FROM public."BuildProject" b JOIN public."CodeProject" c ON c.id=b."codeProjectId"
  WHERE b.id=NEW."buildProjectId" AND b."stackId"='tanstack-start-v1';
 IF owner_id IS NULL OR owner_id IS DISTINCT FROM (NEW.meta->>'ownerId') OR jsonb_typeof(NEW.meta::jsonb) IS DISTINCT FROM 'object' THEN
  RAISE EXCEPTION 'HOSTING_COMMAND_SCOPE_DENIED';
 END IF;
 attempt:=NEW.meta->>'operationId';
 CASE NEW.provider
 WHEN 'zoebuild-hosted-publication-command-v1' THEN
  expected_id:='hosted-command:'||encode(sha256(convert_to(NEW."buildProjectId",'UTF8')),'hex');
  IF NEW.operation<>'deploy' OR NEW."sourceVersion" IS NULL OR NEW."sourceVersion"<1 OR
     NEW.meta->>'kind' IS DISTINCT FROM NEW.provider OR NEW.meta->>'projectId' IS DISTINCT FROM NEW."buildProjectId" OR
     NEW.meta->>'sourceVersion' IS DISTINCT FROM NEW."sourceVersion"::text OR coalesce(attempt,'') !~ '^[A-Za-z0-9_-]{4,128}$' THEN
   RAISE EXCEPTION 'HOSTING_COMMAND_SCOPE_DENIED'; END IF;
 WHEN 'zoebuild-hosted-management-command-v1' THEN
  expected_id:='hosted-management:'||encode(sha256(convert_to(NEW."buildProjectId",'UTF8')),'hex');
  IF NEW.operation<>'deploy' OR NEW.meta->>'kind' IS DISTINCT FROM NEW.provider OR NEW.meta->>'projectId' IS DISTINCT FROM NEW."buildProjectId" OR
     coalesce(attempt,'') !~ '^[A-Za-z0-9_-]{4,128}$' THEN RAISE EXCEPTION 'HOSTING_COMMAND_SCOPE_DENIED'; END IF;
 WHEN 'zoebuild-hosted-publication-command-history-v1' THEN
  expected_id:='hosted-command-history:'||attempt;
  IF TG_OP<>'INSERT' OR NEW.operation<>'deploy' OR NEW.status<>'failed' OR NEW."completedAt" IS NULL OR
     NEW.meta->>'kind' IS DISTINCT FROM 'zoebuild-hosted-publication-command-v1' OR
     NEW.meta->>'projectId' IS DISTINCT FROM NEW."buildProjectId" OR NEW."sourceVersion" IS NULL OR NEW."sourceVersion"<1 OR
     NEW.meta->>'sourceVersion' IS DISTINCT FROM NEW."sourceVersion"::text OR coalesce(attempt,'') !~ '^[A-Za-z0-9_-]{4,128}$' THEN
   RAISE EXCEPTION 'HOSTING_COMMAND_SCOPE_DENIED'; END IF;
 WHEN 'zoebuild-hosted-production-database-v1', 'zoebuild-hosted-private-runtime-v1', 'zoebuild-hosted-rollback-proof-v1', 'zoebuild-hosted-publication-resume-v1' THEN
  IF api OR coalesce(attempt,'') !~ '^[A-Za-z0-9_-]{4,128}$' OR NEW."sourceVersion" IS NULL OR NEW."sourceVersion"<1 OR
     (NEW.provider='zoebuild-hosted-production-database-v1' AND NEW.operation<>'migrate') OR
     (NEW.provider<>'zoebuild-hosted-production-database-v1' AND NEW.operation<>'deploy') OR
     (NEW.provider<>'zoebuild-hosted-publication-resume-v1' AND NEW.meta->>'kind' IS DISTINCT FROM NEW.provider) THEN
   RAISE EXCEPTION 'HOSTING_COMMAND_SCOPE_DENIED'; END IF;
  expected_id:=CASE NEW.provider WHEN 'zoebuild-hosted-production-database-v1' THEN 'hosted-db:'
    WHEN 'zoebuild-hosted-private-runtime-v1' THEN 'hosted-runtime:' WHEN 'zoebuild-hosted-rollback-proof-v1' THEN 'hosted-rollback:' ELSE 'hosted-resume:' END||attempt;
 WHEN 'zoebuild-existing-data-copy-v1', 'zoebuild-verification-migration-v1', 'zoebuild-verification-runtime-v1' THEN
  -- Shared verification journals are writable only for a publication copy,
  -- never a normal editor verification or synthetic browser debug attempt.
  IF api OR NEW.meta->>'kind' IS DISTINCT FROM NEW.provider OR NEW."sourceVersion" IS NULL OR NEW."sourceVersion"<1 THEN
   RAISE EXCEPTION 'HOSTING_COMMAND_SCOPE_DENIED'; END IF;
  resource_id:=NEW.meta->>'resourceId';
  SELECT r.config->>'publicationOperationId' INTO attempt FROM public."BuildResource" r WHERE r.id=resource_id AND r."buildProjectId"=NEW."buildProjectId"
    AND r.type='database' AND r.provider='zoebuild-independent-postgres-v1' AND r.status<>'deleted'
    AND r.config->>'environment'='verification' AND r.config->>'ownerId'=owner_id
    AND r.config->>'sourceVersion'=NEW."sourceVersion"::text AND r.config->>'snapshotSha256'=NEW.meta->>'snapshotSha256'
    AND r.config->>'attemptId'=r.config->>'publicationOperationId' AND NOT (r.config::jsonb ? 'syntheticBrowserDebug');
  IF coalesce(attempt,'') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' OR
     (NEW.provider='zoebuild-verification-runtime-v1' AND (NEW.operation<>'test' OR NEW.meta->>'operationId' IS DISTINCT FROM attempt OR
         coalesce(NEW.meta->>'publicationBindingSha256','') !~ '^[a-f0-9]{64}$')) OR
     (NEW.provider<>'zoebuild-verification-runtime-v1' AND NEW.operation<>'migrate') THEN
   RAISE EXCEPTION 'HOSTING_COMMAND_SCOPE_DENIED'; END IF;
  expected_id:=CASE NEW.provider WHEN 'zoebuild-existing-data-copy-v1' THEN 'copy:' WHEN 'zoebuild-verification-runtime-v1' THEN 'runtime:' ELSE '' END||attempt;
 ELSE RAISE EXCEPTION 'HOSTING_COMMAND_SCOPE_DENIED';
 END CASE;
 IF NEW.id IS DISTINCT FROM expected_id THEN RAISE EXCEPTION 'HOSTING_COMMAND_SCOPE_DENIED'; END IF;
 IF api AND NEW.provider<>'zoebuild-hosted-publication-command-history-v1' THEN
  IF TG_OP='INSERT' THEN
   IF NEW.status<>'queued' OR NEW."completedAt" IS NOT NULL OR NEW."startedAt" IS NOT NULL OR NEW."errorCode" IS NOT NULL THEN
    RAISE EXCEPTION 'HOSTING_COMMAND_SCOPE_DENIED'; END IF;
  ELSIF NOT ((OLD.status IN ('failed','succeeded','canceled') AND NEW.status='queued' AND OLD."completedAt" IS NOT NULL AND NEW."completedAt" IS NULL AND NEW."startedAt" IS NULL AND NEW."errorCode" IS NULL)
     OR (OLD.status='queued' AND NEW.status='canceled' AND NEW.provider='zoebuild-hosted-publication-command-v1' AND NEW."completedAt" IS NOT NULL
      AND NEW.meta IS NOT DISTINCT FROM OLD.meta AND NEW."sourceVersion" IS NOT DISTINCT FROM OLD."sourceVersion" AND NEW."startedAt" IS NOT DISTINCT FROM OLD."startedAt" AND NEW."errorCode" IS NOT DISTINCT FROM OLD."errorCode")) THEN
   RAISE EXCEPTION 'HOSTING_COMMAND_SCOPE_DENIED';
  END IF;
 END IF;
 RETURN NEW;
END $$;
-- Remove inherited defaults; the trigger is the only invocation path.
DO $acl$
DECLARE r record;
BEGIN
 FOR r IN SELECT a.grantee FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
 WHERE p.oid='public.hosting_guard_command_write()'::regprocedure AND a.grantee<>p.proowner LOOP
  EXECUTE 'REVOKE ALL ON FUNCTION public.hosting_guard_command_write() FROM '||CASE WHEN r.grantee=0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(r.grantee)) END||' CASCADE';
 END LOOP;
END $acl$;
CREATE TRIGGER "BuildRun_zoehosting_command_scope" BEFORE INSERT OR UPDATE OR DELETE ON public."BuildRun"
 FOR EACH ROW EXECUTE FUNCTION public.hosting_guard_command_write();
COMMIT;
