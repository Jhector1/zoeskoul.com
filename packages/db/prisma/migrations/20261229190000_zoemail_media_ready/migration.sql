CREATE FUNCTION public.mail_media(business text, project text, actor text, hashes text[]) RETURNS TABLE(id text,name text,sha text) LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT m.id::text,COALESCE(m."displayName",m."originalFileName",m.id)::text,m.sha256::text FROM public."BuildMediaAsset" m
 WHERE public.mail_owner_epoch(business,project,actor) IS NOT NULL AND public.mail_bound_project(business,project)
 AND m."ownerId"=actor AND m."buildProjectId"=project AND m.kind='image' AND m.state='ready' AND (hashes IS NULL OR m.sha256=ANY(hashes)) AND m."trashedAt" IS NULL
 ORDER BY m."createdAt" DESC,m.id
$$;
REVOKE ALL ON FUNCTION public.mail_media(text,text,text,text[]) FROM PUBLIC;
CREATE OR REPLACE FUNCTION public.mail_media(business text, project text, actor text) RETURNS TABLE(id text,name text,sha text) LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT * FROM public.mail_media(business,project,actor,NULL::text[]) LIMIT 60
$$;
