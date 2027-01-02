BEGIN;
-- One row per canonical business. This contains no endpoint or credential.
CREATE TABLE public."MailActivation" (
 business text PRIMARY KEY, state text NOT NULL CHECK(state IN ('pending','starting','ready','failed')),
 lease uuid, due timestamptz(3) NOT NULL DEFAULT now(), attempts integer NOT NULL DEFAULT 0
);
CREATE INDEX "MailActivation_state_due_idx" ON public."MailActivation"(state,due);
REVOKE ALL ON public."MailActivation" FROM PUBLIC;

-- Same positive, bounded, metered resources as mail_context and provision.sql.
CREATE FUNCTION public.mail_eligible(b text) RETURNS boolean LANGUAGE sql STABLE
SET search_path=pg_catalog,pg_temp AS $$
 SELECT count(*)=2 FROM (
   SELECT g.resource FROM public."PlatformResourceGrant" g
   JOIN public."PlatformResourceAccount" a USING ("userId",resource)
   JOIN public."PlatformBusiness" x ON x.id=g."businessId" AND x."ownerId"=g."userId"
   JOIN public."PlatformBusinessMember" m ON m."businessId"=x.id AND m."userId"=x."ownerId"
   JOIN public."PlatformBusinessPermission" p ON p."businessId"=x.id AND p."userId"=m."userId"
   WHERE x.id=b AND m.role='owner' AND m."revokedAt" IS NULL
   AND p.kind='workspace' AND p."resourceId"=b AND p.permission='mail.open'
   AND a."meteredAt" IS NOT NULL AND g."revokedAt" IS NULL
   AND g."startsAt"<=timezone('UTC',statement_timestamp()) AND g."endsAt">timezone('UTC',statement_timestamp())
   AND g.resource IN ('mail_v1_mailboxes','mail_v1_storage_bytes')
   GROUP BY g.resource HAVING sum(g.units) BETWEEN 1 AND 9007199254740991
 ) resources
$$;
REVOKE ALL ON FUNCTION public.mail_eligible(text) FROM PUBLIC;

-- Only the Accounts-authenticated gateway can request setup. No caller-supplied
-- business for personal enrollment. A bound project always takes precedence.
CREATE FUNCTION public.mail_request_workspace(actor text, expected uuid, project text, selected text DEFAULT NULL)
RETURNS TABLE(status text, route text) LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE b text; own text; personal text:='mail-'||actor; t record; job text;
BEGIN
 status:='MAIL_DENIED';
 IF actor IS NULL OR actor !~ '^[A-Za-z0-9_-]{1,123}$' OR NOT EXISTS(
   SELECT FROM public."Account" a JOIN public."ZoeBuildGenerationAccountAuthority" e USING ("userId")
   WHERE a."userId"=actor AND a.provider='keycloak' AND a."providerAccountId"<>'' AND e.epoch=expected FOR SHARE OF a,e)
 THEN RETURN NEXT; RETURN; END IF;
 IF project IS NOT NULL THEN
   SELECT c."ownerId" INTO own FROM public."BuildProject" p JOIN public."CodeProject" c ON c.id=p."codeProjectId"
    WHERE p.id=project AND p.status<>'archived' AND c."archivedAt" IS NULL FOR SHARE OF p,c;
   IF own IS DISTINCT FROM actor OR selected IS NOT NULL THEN RETURN NEXT; RETURN; END IF;
   SELECT "businessId" INTO b FROM public."PlatformBusinessResource" WHERE kind='project' AND "resourceId"=project;
 END IF;
 b:=coalesce(b,selected,personal);
 PERFORM pg_advisory_xact_lock(21002,hashtext(b));
 IF b=personal AND selected IS NULL AND NOT EXISTS(SELECT FROM public."PlatformBusiness" WHERE id=b) THEN
   INSERT INTO public."PlatformBusiness"(id,"ownerId") VALUES(b,actor);
   INSERT INTO public."PlatformBusinessMember"("businessId","userId",role) VALUES(b,actor,'owner');
   INSERT INTO public."PlatformBusinessResource"("businessId",kind,"resourceId") VALUES(b,'workspace',b);
   INSERT INTO public."PlatformBusinessPermission"("businessId","userId",kind,"resourceId",permission)
     SELECT b,actor,'workspace',b,v FROM unnest(ARRAY['mail.open','mail.connect','mail.contacts','mail.forms','mail.studio','mail.marketing','mail.domain']) v;
   INSERT INTO public."PlatformBusinessAudit"(id,"businessId","actorId",operation,detail)
     VALUES(gen_random_uuid(),b,actor,'mail.prepare','{}');
 END IF;
 SELECT x."ownerId" INTO own FROM public."PlatformBusiness" x JOIN public."PlatformBusinessMember" m ON m."businessId"=x.id
 JOIN public."PlatformBusinessPermission" p ON p."businessId"=x.id AND p."userId"=m."userId"
 WHERE x.id=b AND m."userId"=actor AND m."revokedAt" IS NULL AND p.kind='workspace'
 AND p."resourceId"=b AND p.permission='mail.open' FOR SHARE OF m,p;
 IF own IS NULL OR ((project IS NOT NULL OR b=personal) AND own<>actor) THEN RETURN NEXT; RETURN; END IF;
 SELECT * INTO t FROM public."MailTenant" WHERE id=b FOR SHARE;
 SELECT state INTO job FROM public."MailActivation" WHERE business=b;
 IF NOT public.mail_eligible(b) THEN status:='MAIL_SUBSCRIPTION_REQUIRED';
 ELSIF t.id IS NOT NULL AND (t."ownerId"<>own OR (NOT t.enabled AND (job IS NULL OR job='ready'))) THEN status:='MAIL_DENIED';
 ELSIF t.enabled AND (job IS NULL OR job='ready') THEN
   IF t."runtimeLogin"='zoe_mail_tenant_'||left(encode(sha256(convert_to(b,'UTF8')),'hex'),32) AND
      (project IS NULL OR (NOT EXISTS(SELECT FROM public."MailProject" WHERE "projectId"=project AND "tenantId"<>b)
       AND public.platform_bind_owned_project(b,actor,project,actor))) THEN
     IF project IS NOT NULL THEN
       INSERT INTO public."MailProject"("tenantId","projectId") VALUES(b,project) ON CONFLICT DO NOTHING;
       IF NOT EXISTS(SELECT FROM public."MailProject" WHERE "tenantId"=b AND "projectId"=project) THEN RETURN NEXT; RETURN; END IF;
     END IF;
     route:=right(t."runtimeLogin",32); status:='ready';
   END IF;
 ELSIF b=personal AND own=actor AND selected IS NULL AND job IS DISTINCT FROM 'ready' THEN
   INSERT INTO public."MailActivation"(business,state) VALUES(b,'pending') ON CONFLICT DO NOTHING;
   status:=CASE WHEN job='failed' THEN 'MAIL_SETUP_FAILED' ELSE 'MAIL_PROVISIONING' END;
 END IF;
 INSERT INTO public."PlatformBusinessAudit"(id,"businessId","actorId",operation,detail)
 VALUES(gen_random_uuid(),b,actor,'mail.admission',jsonb_build_object('status',status,'project',project));
 RETURN NEXT;
END $$;
REVOKE ALL ON FUNCTION public.mail_request_workspace(text,uuid,text,text) FROM PUBLIC;

-- An expired claim can be taken over. Never claim an existing legacy tenant.
CREATE FUNCTION public.mail_claim_activation() RETURNS TABLE(b text, token uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE public."MailActivation" SET state='failed',lease=NULL WHERE state='starting' AND attempts>=6 AND due<=now();
 RETURN QUERY WITH candidate AS (
   SELECT business FROM public."MailActivation" j WHERE state IN ('pending','starting') AND due<=now()
     AND public.mail_eligible(business) ORDER BY due,business LIMIT 1 FOR UPDATE SKIP LOCKED
 ) UPDATE public."MailActivation" j SET state='starting',lease=gen_random_uuid(),attempts=attempts+1,
    due=now()+interval '3 minutes' FROM candidate c WHERE j.business=c.business RETURNING j.business,j.lease;
END $$;
REVOKE ALL ON FUNCTION public.mail_claim_activation() FROM PUBLIC;

-- Private provisioner only. A single transaction creates both identities and
-- the disabled tenant. Retries never overwrite an existing role or password.
CREATE FUNCTION public.mail_finish_activation(b text, token uuid, verifier text, activate boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE own text; suffix text:=left(encode(sha256(convert_to(b,'UTF8')),'hex'),32);
 login text; grp text; fresh boolean;
BEGIN
 PERFORM pg_advisory_xact_lock(21002,hashtext(b));
 IF NOT EXISTS(SELECT FROM public."MailActivation" WHERE business=b AND state='starting' AND lease=token AND due>clock_timestamp() FOR UPDATE)
 OR NOT public.mail_eligible(b) THEN RETURN false; END IF;
 SELECT x."ownerId" INTO STRICT own FROM public."PlatformBusiness" x
 JOIN public."ZoeBuildGenerationAccountAuthority" e ON e."userId"=x."ownerId"
 WHERE x.id=b AND b='mail-'||x."ownerId" AND EXISTS(SELECT FROM public."Account" a WHERE a."userId"=x."ownerId" AND a.provider='keycloak' AND a."providerAccountId"<>'');
 fresh:=NOT EXISTS(SELECT FROM public."MailTenant" WHERE id=b);
 IF fresh AND (activate IS DISTINCT FROM false OR verifier IS NULL OR verifier !~ '^SCRAM-SHA-256[$]4096:[A-Za-z0-9+/]{22}==[$][A-Za-z0-9+/]{43}=:[A-Za-z0-9+/]{43}=$') THEN RETURN false; END IF;
 FOREACH grp IN ARRAY ARRAY['zoe_mail_runtime','zoe_mail_outbox'] LOOP
   login:=CASE WHEN grp='zoe_mail_runtime' THEN 'zoe_mail_tenant_' ELSE 'zoe_mail_events_' END||suffix;
   IF fresh THEN
     EXECUTE format('CREATE ROLE %I LOGIN PASSWORD %L INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 8',
       login,CASE WHEN grp='zoe_mail_runtime' THEN verifier END);
     EXECUTE format('GRANT %I TO %I WITH INHERIT TRUE, SET FALSE, ADMIN FALSE',grp,login);
   END IF;
   IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname=login AND rolcanlogin AND rolinherit AND rolconnlimit=8
     AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolbypassrls OR rolreplication))
     OR NOT pg_has_role(login,grp,'MEMBER')
     OR EXISTS(SELECT FROM pg_auth_members WHERE member=login::regrole AND (roleid<>grp::regrole OR admin_option OR set_option OR NOT inherit_option))
     OR has_any_column_privilege(login,'public."PlatformResourceGrant"','SELECT,INSERT,UPDATE')
     OR has_any_column_privilege(login,'public."User"','SELECT,UPDATE')
   THEN RAISE EXCEPTION 'Unsafe tenant login'; END IF;
 END LOOP;
 IF fresh THEN
   INSERT INTO public."MailTenant"(id,"ownerId","runtimeLogin","outboxLogin") VALUES(b,own,'zoe_mail_tenant_'||suffix,'zoe_mail_events_'||suffix);
 END IF;
 IF NOT EXISTS(SELECT FROM public."MailTenant" WHERE id=b AND NOT enabled AND "ownerId"=own AND "runtimeLogin"='zoe_mail_tenant_'||suffix AND "outboxLogin"='zoe_mail_events_'||suffix) THEN RETURN false; END IF;
 IF activate THEN
   UPDATE public."MailTenant" SET enabled=true WHERE id=b;
   UPDATE public."MailActivation" SET state='ready',lease=NULL WHERE business=b;
 END IF;
 INSERT INTO public."PlatformBusinessAudit"(id,"businessId","actorId",operation,detail)
 VALUES(gen_random_uuid(),b,session_user,CASE WHEN activate THEN 'mail.activate' ELSE 'mail.provision' END,'{}');
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.mail_finish_activation(text,uuid,text,boolean) FROM PUBLIC;
COMMIT;
