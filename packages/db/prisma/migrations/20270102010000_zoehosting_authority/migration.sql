-- Durable admission for the new fenced Hosting entrypoints. No automatic
-- expiration: a dead process may have dispatched an external mutation.
-- An owner-only mode transition is a primitive, NOT a rollout controller.
BEGIN;
CREATE TABLE public."ZoeHostingAuthority" (
 id integer PRIMARY KEY CHECK (id=1),
 mode text NOT NULL CHECK (mode IN ('embedded','closed','private')),
 generation integer NOT NULL CHECK (generation>0)
);
INSERT INTO public."ZoeHostingAuthority" VALUES (1,'embedded',1);
CREATE TABLE public."ZoeHostingAdmission" (
 ticket uuid PRIMARY KEY,
 generation integer NOT NULL CHECK (generation>0),
 actor text NOT NULL,
 lane text NOT NULL CHECK (lane IN ('embedded-web','embedded-worker','private-api','private-worker')),
 "admittedAt" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE FUNCTION public.hosting_authority_lane(l text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 -- Refuse a runtime login that gained direct privileges through a later
 -- broad grant or membership. Such drift is not an authorized writer.
 IF pg_has_role(session_user,current_user,'MEMBER') OR
    has_table_privilege(session_user,'public."ZoeHostingAuthority"','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR
    has_table_privilege(session_user,'public."ZoeHostingAdmission"','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR
    has_any_column_privilege(session_user,'public."ZoeHostingAuthority"','SELECT,INSERT,UPDATE,REFERENCES') OR
    has_any_column_privilege(session_user,'public."ZoeHostingAdmission"','SELECT,INSERT,UPDATE,REFERENCES') OR
    has_function_privilege(session_user,'public.hosting_authority_change(integer,text,text)','EXECUTE') THEN
  RAISE EXCEPTION 'HOSTING_AUTHORITY_PRIVILEGE_DRIFT';
 END IF;
 IF session_user='zoeskoul_app' AND l IN ('embedded-web','embedded-worker') THEN RETURN 'embedded'; END IF;
 IF (session_user='zoehosting_api' AND l='private-api') OR (session_user='zoehosting_worker' AND l='private-worker') THEN RETURN 'private'; END IF;
 RAISE EXCEPTION 'HOSTING_AUTHORITY_ACTOR';
END $$;
CREATE FUNCTION public.hosting_authority_ready(l text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE wanted text;
BEGIN
 wanted:=public.hosting_authority_lane(l);
 RETURN NOT pg_is_in_recovery() AND EXISTS(SELECT FROM public."ZoeHostingAuthority" WHERE id=1 AND mode=wanted);
END $$;
CREATE FUNCTION public.hosting_authority_lock() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET lock_timeout='2s' AS $$
BEGIN
 IF pg_is_in_recovery() OR current_setting('transaction_isolation')<>'read committed' THEN RAISE EXCEPTION 'HOSTING_AUTHORITY_CONTEXT'; END IF;
 PERFORM id FROM public."ZoeHostingAuthority" WHERE id=1 FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'HOSTING_AUTHORITY_MISSING'; END IF;
END $$;
CREATE FUNCTION public.hosting_authority_admit(l text,t uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET lock_timeout='2s' AS $$
DECLARE wanted text; g integer;
BEGIN
 wanted:=public.hosting_authority_lane(l);
 IF t IS NULL THEN RAISE EXCEPTION 'HOSTING_AUTHORITY_TICKET'; END IF;
 PERFORM public.hosting_authority_lock();
 SELECT generation INTO g FROM public."ZoeHostingAuthority" WHERE id=1 AND mode=wanted;
 IF NOT FOUND THEN RETURN false; END IF;
 -- No replay of a ticket after a lost admit acknowledgement. No lease TTL.
 INSERT INTO public."ZoeHostingAdmission"(ticket,generation,actor,lane) VALUES(t,g,session_user,l);
 RETURN true;
END $$;
CREATE FUNCTION public.hosting_authority_leave(l text,t uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET lock_timeout='2s' AS $$
BEGIN
 PERFORM public.hosting_authority_lane(l);
 PERFORM public.hosting_authority_lock();
 -- A closed gate must allow admitted work to finish, across generations.
 DELETE FROM public."ZoeHostingAdmission" WHERE ticket=t AND actor=session_user AND lane=l;
 RETURN FOUND;
END $$;
CREATE FUNCTION public.hosting_authority_change(g integer,previous text,next_mode text) RETURNS integer
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp SET lock_timeout='2s' AS $$
BEGIN
 -- Only the schema owner may invoke this primitive. It never substitutes
 -- for external drain, old-image exclusion or reviewed release evidence.
 PERFORM public.hosting_authority_lock();
 IF g IS NULL OR previous IS NULL OR next_mode IS NULL OR NOT ((previous IN ('embedded','private') AND next_mode='closed') OR (previous='closed' AND next_mode IN ('embedded','private'))) THEN
  RAISE EXCEPTION 'HOSTING_AUTHORITY_TRANSITION';
 END IF;
 IF NOT EXISTS(SELECT FROM public."ZoeHostingAuthority" WHERE id=1 AND generation=g AND mode=previous) THEN RAISE EXCEPTION 'HOSTING_AUTHORITY_STALE'; END IF;
 IF next_mode<>'closed' AND EXISTS(SELECT FROM public."ZoeHostingAdmission") THEN RAISE EXCEPTION 'HOSTING_AUTHORITY_NOT_DRAINED'; END IF;
 UPDATE public."ZoeHostingAuthority" SET mode=next_mode,generation=generation+1 WHERE id=1;
 RETURN g+1;
END $$;
-- Strip inherited default grants, including non-PUBLIC grants. Runtime roles
-- never receive table writes, transition authority or internal lock helpers.
DO $acl$
DECLARE r record; actor text;
BEGIN
 FOR r IN SELECT DISTINCT c.oid,a.grantee FROM pg_class c CROSS JOIN LATERAL aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a
  WHERE c.oid IN ('public."ZoeHostingAuthority"'::regclass,'public."ZoeHostingAdmission"'::regclass) AND a.grantee<>c.relowner
 LOOP
  EXECUTE 'REVOKE ALL ON TABLE '||r.oid::regclass||' FROM '||CASE WHEN r.grantee=0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(r.grantee)) END||' CASCADE';
 END LOOP;
 FOR r IN SELECT DISTINCT p.oid,a.grantee FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
  WHERE p.pronamespace='public'::regnamespace AND p.proname IN ('hosting_authority_lane','hosting_authority_ready','hosting_authority_lock','hosting_authority_admit','hosting_authority_leave','hosting_authority_change') AND a.grantee<>p.proowner
 LOOP
  EXECUTE 'REVOKE ALL ON FUNCTION '||r.oid::regprocedure||' FROM '||CASE WHEN r.grantee=0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(r.grantee)) END||' CASCADE';
 END LOOP;
 FOREACH actor IN ARRAY ARRAY['zoeskoul_app','zoehosting_api','zoehosting_worker'] LOOP
  IF EXISTS(SELECT FROM pg_roles WHERE rolname=actor) THEN
   -- An owner or member of the owner role would defeat the ACL boundary.
   IF pg_has_role(actor::name,current_user,'MEMBER') THEN RAISE EXCEPTION 'HOSTING_AUTHORITY_ROLE_OWNERSHIP'; END IF;
   EXECUTE 'GRANT EXECUTE ON FUNCTION public.hosting_authority_ready(text),public.hosting_authority_admit(text,uuid),public.hosting_authority_leave(text,uuid) TO '||quote_ident(actor);
  END IF;
 END LOOP;
END $acl$;
COMMIT;
