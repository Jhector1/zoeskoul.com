-- Restrict Mail logout to the session hashes taken from the canonical browser lease.
-- No account epoch rotation or direct identity/session table grants.
BEGIN;
CREATE FUNCTION public.mail_revoke_browser(business text, actor text, expected uuid, hashes jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF jsonb_typeof(hashes) IS DISTINCT FROM 'array' THEN RETURN false; END IF;
  IF EXISTS (SELECT FROM jsonb_array_elements(hashes) x(value)
    WHERE jsonb_typeof(value) <> 'string' OR (value #>> '{}') !~ '^[a-f0-9]{64}$') THEN RETURN false; END IF;
  -- The existing login-bound membership/epoch projection locks the authority rows.
  IF NOT EXISTS (SELECT FROM public.mail_context(business,actor) c WHERE c.epoch=expected) THEN RETURN false; END IF;
  UPDATE public."ZoeBuildGenerationSessionAuthority" s
    SET "revokedAt"=clock_timestamp() AT TIME ZONE 'UTC'
    WHERE s."userId"=actor AND s.epoch=expected AND s."revokedAt" IS NULL
      AND s."sessionHash" IN (SELECT value FROM jsonb_array_elements_text(hashes));
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.mail_revoke_browser(text,text,uuid,jsonb) FROM PUBLIC;

-- Canonical project graph mutation, called by the privileged control plane and
-- the login-bound Mail enrollment wrapper below. Invoker rights; no PUBLIC use.
CREATE FUNCTION public.platform_bind_owned_project(business_id text, actor_id text, project_id text, audit_actor text)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $$
DECLARE bound_business text; inserted integer;
BEGIN
  IF NOT EXISTS (SELECT FROM public."PlatformBusiness" b JOIN public."PlatformBusinessMember" m
    ON m."businessId"=b.id AND m."userId"=actor_id AND m."revokedAt" IS NULL AND m.role='owner'
    WHERE b.id=business_id AND b."ownerId"=actor_id FOR UPDATE OF b) THEN RETURN false; END IF;
  IF NOT EXISTS (SELECT FROM public."BuildProject" p JOIN public."CodeProject" c ON c.id=p."codeProjectId"
    WHERE p.id=project_id AND p.status<>'archived' AND c."archivedAt" IS NULL AND c."ownerId"=actor_id
    FOR SHARE OF p,c) THEN RETURN false; END IF;
  INSERT INTO public."PlatformBusinessResource" ("businessId",kind,"resourceId")
    VALUES (business_id,'project',project_id) ON CONFLICT (kind,"resourceId") DO NOTHING;
  GET DIAGNOSTICS inserted=ROW_COUNT;
  SELECT "businessId" INTO bound_business FROM public."PlatformBusinessResource" WHERE kind='project' AND "resourceId"=project_id;
  IF bound_business IS DISTINCT FROM business_id THEN RETURN false; END IF;
  IF inserted=1 THEN
    INSERT INTO public."PlatformBusinessAudit" (id,"businessId","actorId",operation,detail)
      VALUES (gen_random_uuid(),business_id,audit_actor,'bind',jsonb_build_object('op','bind','kind','project','resourceId',project_id));
  END IF;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.platform_bind_owned_project(text,text,text,text) FROM PUBLIC;

-- A restricted runtime may bind only its own enabled tenant's owned project.
-- No tenant creation, mailbox grants, resource grants, sender approval, or new login.
CREATE FUNCTION public.mail_enroll_project(business_id text, actor_id text, expected uuid, project_id text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE existing_tenant text; inserted integer;
BEGIN
  -- Serialize same-business enrollment before taking mail_context's shared locks.
  IF NOT EXISTS (SELECT FROM public."PlatformBusiness" b JOIN public."MailTenant" t
    ON t.id=b.id AND t."ownerId"=b."ownerId" AND t.enabled AND t."runtimeLogin"=session_user
    WHERE b.id=business_id AND b."ownerId"=actor_id FOR UPDATE OF b) THEN RETURN false; END IF;
  IF NOT EXISTS (SELECT FROM public.mail_context(business_id,actor_id) c WHERE c.epoch=expected
    AND c.rights @> jsonb_build_array(jsonb_build_array('workspace',business_id,'mail.open'))) THEN RETURN false; END IF;
  SELECT "tenantId" INTO existing_tenant FROM public."MailProject" WHERE "projectId"=project_id;
  IF existing_tenant IS NOT NULL AND existing_tenant<>business_id THEN RETURN false; END IF;
  IF NOT public.platform_bind_owned_project(business_id,actor_id,project_id,actor_id) THEN RETURN false; END IF;
  INSERT INTO public."MailProject" ("tenantId","projectId") VALUES (business_id,project_id)
    ON CONFLICT ("tenantId","projectId") DO NOTHING;
  GET DIAGNOSTICS inserted=ROW_COUNT;
  IF inserted=1 THEN
    INSERT INTO public."PlatformBusinessAudit" (id,"businessId","actorId",operation,detail)
      VALUES (gen_random_uuid(),business_id,actor_id,'mail.project.enroll',jsonb_build_object('projectId',project_id));
  END IF;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.mail_enroll_project(text,text,uuid,text) FROM PUBLIC;
COMMIT;
