BEGIN;
CREATE FUNCTION public.mail_directory_active(actor text, expected uuid) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM public."ZoeBuildGenerationAccountAuthority" a
 JOIN public."Account" k USING ("userId") WHERE a."userId"=actor AND a.epoch=expected
 AND k.provider='keycloak' AND k."providerAccountId"<>'')
$$;
CREATE FUNCTION public.mail_directory_logout(actor text,expected uuid,hashes jsonb) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF jsonb_typeof(hashes) IS DISTINCT FROM 'array' OR NOT public.mail_directory_active(actor,expected)
 OR EXISTS(SELECT FROM jsonb_array_elements_text(hashes) h WHERE h !~ '^[0-9a-f]{64}$') THEN RETURN false; END IF;
 UPDATE public."ZoeBuildGenerationSessionAuthority" s SET "revokedAt"=timezone('UTC',clock_timestamp())
 WHERE s."userId"=actor AND s.epoch=expected AND s."revokedAt" IS NULL
 AND s."sessionHash" IN (SELECT jsonb_array_elements_text(hashes));
 RETURN true;
END $$;
CREATE FUNCTION public.mail_project_route(project text) RETURNS text
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT right(t."runtimeLogin",32) FROM public."MailProject" m
 JOIN public."MailTenant" t ON t.id=m."tenantId"
 JOIN public."PlatformBusinessResource" r ON r.kind='project' AND r."resourceId"=project AND r."businessId"=t.id
 JOIN public."PlatformBusiness" b ON b.id=t.id AND b."ownerId"=t."ownerId"
 JOIN public."BuildProject" p ON p.id=project JOIN public."CodeProject" c ON c.id=p."codeProjectId"
 LEFT JOIN public."MailActivation" a ON a.business=t.id
 WHERE m."projectId"=project AND p.status<>'archived' AND c."archivedAt" IS NULL AND c."ownerId"=t."ownerId"
 AND t.enabled AND (a.business IS NULL OR a.state='ready') AND public.mail_eligible(t.id)
 AND t."runtimeLogin"='zoe_mail_tenant_'||left(encode(sha256(convert_to(t.id,'UTF8')),'hex'),32)
$$;
REVOKE ALL ON FUNCTION public.mail_directory_active(text,uuid),public.mail_directory_logout(text,uuid,jsonb),public.mail_project_route(text) FROM PUBLIC;
COMMIT;
