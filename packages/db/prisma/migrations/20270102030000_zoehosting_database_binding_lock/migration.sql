-- Read-only production binding lock for an admitted private publication worker.
-- No vault access, DDL transport, resource mutation or production cutover.
BEGIN;
SET LOCAL lock_timeout='10s';
CREATE FUNCTION public.hosting_lock_production_binding(p_ticket uuid,p_owner text,p_project text,p_source integer,p_operation text,p_snapshot text,p_generation text,p_resource text,p_platform text,p_application text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET lock_timeout='2s' AS $$
DECLARE v_code_project text; v_generation text; v_status text;
BEGIN
 IF session_user<>'zoehosting_worker' OR pg_is_in_recovery() OR current_setting('transaction_isolation')<>'read committed' THEN
  RAISE EXCEPTION 'HOSTING_DATABASE_BINDING_SCOPE_DENIED';
 END IF;
 PERFORM public.hosting_authority_lane('private-worker');
 IF p_ticket IS NULL OR coalesce(p_owner,'')='' OR length(p_owner)>128 OR coalesce(p_project,'') !~ '^[A-Za-z0-9_-]{4,128}$'
  OR p_source IS NULL OR p_source<1 OR coalesce(p_operation,'') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
  OR coalesce(p_snapshot,'') !~ '^[a-f0-9]{64}$' OR coalesce(p_generation,'') !~ '^(0|[1-9][0-9]{0,18})$'
  OR coalesce(p_resource,'') !~ '^[A-Za-z0-9_-]{4,128}$' OR coalesce(p_platform,'') !~ '^[0-9]{1,20}$'
  OR coalesce(p_application,'') !~ '^[0-9]{1,20}$' OR p_application=p_platform
  OR (SELECT system_identifier::text FROM pg_catalog.pg_control_system()) IS DISTINCT FROM p_platform THEN
  RETURN false;
 END IF;
 -- An exact durable ticket, not simply another request's role-wide admission.
 -- Hold the ticket until the surrounding short transaction finishes.
 PERFORM t.ticket FROM public."ZoeHostingAdmission" t WHERE t.ticket=p_ticket AND t.actor=session_user AND t.lane='private-worker' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'APP_DATABASE_SCOPE_STALE'; END IF;
 -- Same project locks as the canonical coordinator, including source edits.
 SELECT c.id INTO v_code_project FROM public."BuildProject" b JOIN public."CodeProject" c ON c.id=b."codeProjectId"
 WHERE b.id=p_project AND c."ownerId"=p_owner AND c."currentVersion"=p_source AND c."archivedAt" IS NULL
 AND c.visibility='private' AND c."scopeKind"='personal' AND b.status<>'archived' AND b."stackId"='tanstack-start-v1' FOR UPDATE OF b,c;
 IF NOT FOUND THEN RAISE EXCEPTION 'APP_DATABASE_SCOPE_STALE'; END IF;
 PERFORM v.id FROM public."CodeProjectRevision" v WHERE v."projectId"=v_code_project AND v.version=p_source FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'APP_DATABASE_SCOPE_STALE'; END IF;
 SELECT a.generation::text INTO v_generation FROM public."BuildHostedActivation" a WHERE a."buildProjectId"=p_project FOR SHARE;
 IF coalesce(v_generation,'0') IS DISTINCT FROM p_generation THEN RAISE EXCEPTION 'APP_DATABASE_SCOPE_STALE'; END IF;
 -- Recovery of a failed command requires its exact pending publication.
 SELECT r.status::text INTO v_status FROM public."BuildRun" r WHERE r.id='hosted-command:'||encode(sha256(convert_to(p_project,'UTF8')),'hex')
 AND r."buildProjectId"=p_project AND r.provider='zoebuild-hosted-publication-command-v1' AND r.operation='deploy' AND r."sourceVersion"=p_source
 AND r.meta->>'kind'=r.provider AND r.meta->>'ownerId'=p_owner AND r.meta->>'projectId'=p_project
 AND r.meta->>'sourceVersion'=p_source::text AND r.meta->>'operationId'=p_operation AND r.meta->>'snapshotSha256'=p_snapshot AND r.meta->>'expectedGeneration'=p_generation
 AND ((r.status='running' AND r."completedAt" IS NULL AND r."errorCode" IS NULL) OR
      (r.status='failed' AND r."completedAt" IS NOT NULL)) FOR SHARE OF r;
 IF NOT FOUND THEN RAISE EXCEPTION 'APP_DATABASE_SCOPE_STALE'; END IF;
 IF v_status='failed' THEN
  PERFORM o.id FROM public."BuildHostedPublicationOperation" o WHERE o.id=p_operation AND o."buildProjectId"=p_project
   AND o."requestedByOwnerId"=p_owner AND o.action='publish' AND o."expectedGeneration"::text=p_generation AND o."targetSourceVersion"=p_source
   AND o."completedAt" IS NULL AND o."supersededBy" IS NULL AND o."activationToken" IS NULL FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'APP_DATABASE_SCOPE_STALE'; END IF;
 END IF;
 PERFORM r.id FROM public."BuildResource" r WHERE r.id=p_resource AND r."buildProjectId"=p_project AND r.type='database'
 AND r.provider='zoebuild-independent-postgres-v1' AND r.status='ready' AND r.config->>'environment'='production'
 AND r.config->>'ownerId'=p_owner AND r.config->>'clusterSystemId'=p_application FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'APP_DATABASE_SCOPE_STALE'; END IF;
 RETURN true;
END $$;
-- Remove all implicit/default EXECUTE privileges, not just PUBLIC.
DO $acl$
DECLARE v_grantee oid; v_function regprocedure:='public.hosting_lock_production_binding(uuid,text,text,integer,text,text,text,text,text,text)'::regprocedure;
BEGIN
 FOR v_grantee IN SELECT a.grantee FROM pg_catalog.pg_proc p CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(p.proacl,pg_catalog.acldefault('f',p.proowner))) a WHERE p.oid=v_function AND a.grantee<>p.proowner LOOP
  EXECUTE 'REVOKE ALL ON FUNCTION '||v_function||' FROM '||CASE WHEN v_grantee=0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(v_grantee)) END||' CASCADE';
 END LOOP;
 IF EXISTS(SELECT FROM pg_catalog.pg_roles WHERE rolname='zoehosting_worker') THEN
  IF pg_has_role('zoehosting_worker',current_user,'MEMBER') THEN RAISE EXCEPTION 'HOSTING_AUTHORITY_ROLE_OWNERSHIP'; END IF;
  GRANT EXECUTE ON FUNCTION public.hosting_lock_production_binding(uuid,text,text,integer,text,text,text,text,text,text) TO zoehosting_worker;
 END IF;
END $acl$;
COMMIT;
