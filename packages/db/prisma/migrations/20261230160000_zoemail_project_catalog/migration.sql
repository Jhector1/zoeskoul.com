BEGIN;
-- The restricted runtime may discover only the signed-in owner's existing,
-- live, bound projects in its own enabled business. No project content or secrets.
CREATE FUNCTION public.mail_project_catalog(business text, actor text, expected uuid)
RETURNS TABLE(id text, title text) LANGUAGE sql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
 SELECT p.id, c.title
 FROM public."MailProject" m
 JOIN public."BuildProject" p ON p.id=m."projectId"
 JOIN public."CodeProject" c ON c.id=p."codeProjectId"
 WHERE m."tenantId"=business AND c."ownerId"=actor
   AND c."archivedAt" IS NULL AND p.status<>'archived'
   AND EXISTS (SELECT FROM public.mail_context(business,actor) x
      WHERE x.epoch=expected AND x.rights @> jsonb_build_array(jsonb_build_array('workspace',business,'mail.open')))
   AND public.mail_owner_epoch(business,p.id,actor)=expected
   AND public.mail_bound_project(business,p.id)
 ORDER BY c.title,p.id
 LIMIT 501
$$;
REVOKE ALL ON FUNCTION public.mail_project_catalog(text,text,uuid) FROM PUBLIC;
-- Existing installations already have the restricted role; fresh installations
-- receive this same function grant in roles.sql after migrations.
DO $$ BEGIN
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='zoe_mail_runtime') THEN
  GRANT EXECUTE ON FUNCTION public.mail_project_catalog(text,text,uuid) TO zoe_mail_runtime;
 END IF;
END $$;
COMMIT;
