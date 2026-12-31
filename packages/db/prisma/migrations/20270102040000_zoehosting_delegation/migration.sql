-- One delegated command per private-worker ticket. No DDL, SQL payloads,
-- secret identifiers or caller-supplied endpoint in the capability.
BEGIN;
SET LOCAL lock_timeout='10s';
ALTER TABLE public."ZoeHostingAdmission"
 ADD COLUMN "commandId" text,
 ADD COLUMN "commandDigest" text,
 ADD COLUMN "delegationState" text CHECK ("delegationState" IN ('bound','executing','finished'));

CREATE FUNCTION public.hosting_delegate(t uuid, cmd text, fingerprint text, phase text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET lock_timeout='2s' AS $$
DECLARE a public."ZoeHostingAdmission"%ROWTYPE; b text;
BEGIN
 IF phase IS NULL OR phase NOT IN ('bind','claim','finish') OR
    coalesce(fingerprint,'') !~ '^[a-f0-9]{64}$' OR
    coalesce(cmd,'') !~ '^hosted-(command|management):[a-f0-9]{64}$' THEN RETURN false; END IF;
 IF phase='bind' THEN
  IF session_user<>'zoehosting_worker' THEN RETURN false; END IF;
  PERFORM public.hosting_authority_lane('private-worker');
 ELSE
  IF session_user<>'zoeskoul_app' THEN RETURN false; END IF;
  PERFORM public.hosting_authority_lane('embedded-worker');
 END IF;
 PERFORM public.hosting_authority_lock();
 SELECT * INTO a FROM public."ZoeHostingAdmission" WHERE ticket=t AND actor='zoehosting_worker' AND lane='private-worker' FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 IF phase='bind' THEN
  IF a."delegationState" IS NOT NULL OR NOT EXISTS(SELECT FROM public."ZoeHostingAuthority" WHERE id=1 AND mode='private' AND generation=a.generation)
    THEN RETURN false; END IF;
  b:='bound';
 ELSE
  IF a."commandId" IS DISTINCT FROM cmd OR a."commandDigest" IS DISTINCT FROM fingerprint OR
     a."delegationState" IS DISTINCT FROM (CASE WHEN phase='claim' THEN 'bound' ELSE 'executing' END)
    THEN RETURN false; END IF;
  b:=CASE WHEN phase='claim' THEN 'executing' ELSE 'finished' END;
 END IF;
 IF phase<>'finish' THEN
  IF NOT EXISTS(SELECT FROM public."BuildRun" r JOIN public."BuildProject" p ON p.id=r."buildProjectId"
   JOIN public."CodeProject" c ON c.id=p."codeProjectId"
   WHERE r.id=cmd AND r.operation='deploy' AND r.status IN ('queued','running','failed')
   AND r.provider IN ('zoebuild-hosted-publication-command-v1','zoebuild-hosted-management-command-v1')
   AND r.provider=r.meta->>'kind' AND r.meta->>'ownerId'=c."ownerId" AND r.meta->>'projectId'=p.id
   AND p."stackId"='tanstack-start-v1' AND p.status<>'archived' AND c."archivedAt" IS NULL
   AND c.visibility='private' AND c."scopeKind"='personal') THEN RETURN false; END IF;
 END IF;
 UPDATE public."ZoeHostingAdmission" SET "commandId"=cmd,"commandDigest"=fingerprint,"delegationState"=b WHERE ticket=t;
 RETURN true;
END $$;
CREATE UNIQUE INDEX "ZoeHostingAdmission_executing" ON public."ZoeHostingAdmission" ("commandId") WHERE "delegationState"='executing';
CREATE FUNCTION public.hosting_pin_task() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF OLD."delegationState"='executing' THEN RAISE EXCEPTION 'HOSTING_DELEGATION_ACTIVE'; END IF;
 RETURN OLD;
END $$;
CREATE TRIGGER hosting_pin_task BEFORE DELETE ON public."ZoeHostingAdmission" FOR EACH ROW EXECUTE FUNCTION public.hosting_pin_task();

-- Old Build images may not know about admission. Exclude their hosting
-- writes at the database too. Keep unrelated journals and FK cleanup intact.
CREATE FUNCTION public.hosting_writer_fence() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET lock_timeout='2s' AS $$
DECLARE gate text;
BEGIN
 IF session_user NOT IN ('zoeskoul_app','zoehosting_api','zoehosting_worker') THEN RETURN NEW; END IF;
 IF TG_TABLE_NAME='BuildRun' THEN
  IF coalesce(NEW.provider,'') NOT LIKE 'zoebuild-hosted-%' AND
     (TG_OP='INSERT' OR coalesce(OLD.provider,'') NOT LIKE 'zoebuild-hosted-%') THEN RETURN NEW; END IF;
 ELSIF TG_TABLE_NAME='BuildHostedHostname' THEN
  IF TG_OP='UPDATE' AND NEW."buildProjectId" IS NULL THEN RETURN NEW; END IF;
 END IF;
 SELECT mode INTO STRICT gate FROM public."ZoeHostingAuthority" WHERE id=1 FOR SHARE;
 IF session_user='zoeskoul_app' THEN
  IF gate='embedded' OR (gate='closed' AND EXISTS(SELECT FROM public."ZoeHostingAdmission" WHERE actor=session_user AND lane IN ('embedded-web','embedded-worker'))) THEN RETURN NEW; END IF;
 ELSIF gate IN ('private','closed') AND EXISTS(SELECT FROM public."ZoeHostingAdmission"
   WHERE actor=session_user AND lane=CASE WHEN session_user='zoehosting_api' THEN 'private-api' ELSE 'private-worker' END) THEN
  RETURN NEW;
 END IF;
 RAISE EXCEPTION 'HOSTING_PREVIOUS_WRITER_FENCED';
END $$;
CREATE TRIGGER hosting_writer_fence BEFORE INSERT OR UPDATE ON public."BuildRun" FOR EACH ROW EXECUTE FUNCTION public.hosting_writer_fence();
CREATE TRIGGER hosting_writer_fence BEFORE INSERT OR UPDATE ON public."BuildHostedPublicationOperation" FOR EACH ROW EXECUTE FUNCTION public.hosting_writer_fence();
CREATE TRIGGER hosting_writer_fence BEFORE INSERT OR UPDATE ON public."BuildHostedActivation" FOR EACH ROW EXECUTE FUNCTION public.hosting_writer_fence();
CREATE TRIGGER hosting_writer_fence BEFORE INSERT OR UPDATE ON public."BuildHostedHostname" FOR EACH ROW EXECUTE FUNCTION public.hosting_writer_fence();
CREATE TRIGGER hosting_writer_fence BEFORE INSERT OR UPDATE ON public."BuildCustomDomain" FOR EACH ROW EXECUTE FUNCTION public.hosting_writer_fence();

-- A transition receipt commits with the actual gate change or ticket resolution.
CREATE TABLE public."ZoeHostingTransition" (
 digest text PRIMARY KEY CHECK (digest ~ '^[a-f0-9]{64}$'),
 action text NOT NULL CHECK (action IN ('close','open','reconcile')),
 generation integer NOT NULL,
 evidence jsonb NOT NULL,
 "recordedAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
DO $acl$
DECLARE r record; actor text;
BEGIN
 FOR r IN SELECT DISTINCT p.oid,a.grantee FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
 WHERE p.pronamespace='public'::regnamespace AND p.proname IN ('hosting_delegate','hosting_pin_task','hosting_writer_fence') AND a.grantee<>p.proowner LOOP
  EXECUTE 'REVOKE ALL ON FUNCTION '||r.oid::regprocedure||' FROM '||CASE WHEN r.grantee=0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(r.grantee)) END||' CASCADE';
 END LOOP;
 FOR r IN SELECT DISTINCT a.grantee FROM pg_class c CROSS JOIN LATERAL aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a
 WHERE c.oid='public."ZoeHostingTransition"'::regclass AND a.grantee<>c.relowner LOOP
  EXECUTE 'REVOKE ALL ON public."ZoeHostingTransition" FROM '||CASE WHEN r.grantee=0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(r.grantee)) END||' CASCADE';
 END LOOP;
 FOREACH actor IN ARRAY ARRAY['zoeskoul_app','zoehosting_worker'] LOOP
  IF EXISTS(SELECT FROM pg_roles WHERE rolname=actor) THEN
   IF pg_has_role(actor::name,current_user,'MEMBER') THEN RAISE EXCEPTION 'HOSTING_AUTHORITY_ROLE_OWNERSHIP'; END IF;
   EXECUTE 'GRANT EXECUTE ON FUNCTION public.hosting_delegate(uuid,text,text,text) TO '||quote_ident(actor);
  END IF;
 END LOOP;
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='zoehosting_worker') THEN
  REVOKE INSERT,UPDATE ON public."BuildResource" FROM zoehosting_worker;
 END IF;
END $acl$;
COMMIT;
