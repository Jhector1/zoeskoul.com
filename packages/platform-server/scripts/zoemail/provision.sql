\set ON_ERROR_STOP on
-- Only the locked operator controller may request enablement.
\if :{?mode}
\else
\set mode provision
\endif
\if :{?approved_sources}
\else
\set approved_sources '[]'
\endif
BEGIN ISOLATION LEVEL SERIALIZABLE;
\if :{?first_approval}
-- The canonical resource writer takes account locks at READ COMMITTED.
SET TRANSACTION ISOLATION LEVEL READ COMMITTED;
\endif
SET LOCAL search_path=pg_catalog,public;
SET LOCAL lock_timeout='5s';
CREATE TEMP TABLE mail_request ON COMMIT DROP AS
SELECT :'mode'::text AS mode, :'approved_sources'::jsonb AS sources, :'business'::text AS business, :'project'::text AS project, :'owner'::text AS owner_id,
       :'cluster'::text AS cluster, :'database'::text AS db, :'operator'::text AS operator;
DO $$
DECLARE r record; suffix text; login text; grp text; existing boolean;
BEGIN
 SELECT * INTO STRICT r FROM pg_temp.mail_request;
 IF current_database()<>r.db OR current_user<>session_user OR session_user<>r.operator OR
    current_setting('server_version_num')::int/10000<>17 OR pg_is_in_recovery() OR
    r.cluster<>(SELECT system_identifier::text FROM pg_control_system()) OR
    r.business !~ '^[A-Za-z0-9_-]{1,128}$' OR
    NOT EXISTS (SELECT FROM pg_roles WHERE rolname=session_user AND (rolsuper OR rolcreaterole))
 THEN RAISE EXCEPTION 'Mail control plane mismatch'; END IF;
 IF r.mode NOT IN ('prepare','provision','activate') OR
    NOT EXISTS (SELECT FROM public."Account" a JOIN public."ZoeBuildGenerationAccountAuthority" e USING ("userId")
       WHERE a."userId"=r.owner_id AND a.provider='keycloak' AND a."providerAccountId"<>'' AND e.epoch IS NOT NULL)
    OR NOT EXISTS (SELECT FROM public."BuildProject" p JOIN public."CodeProject" c ON p."codeProjectId"=c.id
       WHERE p.id=r.project AND c."ownerId"=r.owner_id AND c."archivedAt" IS NULL AND p.status<>'archived' FOR SHARE OF p,c)
    OR EXISTS (SELECT FROM public."PlatformBusinessResource" WHERE kind='project' AND "resourceId"=r.project AND "businessId"<>r.business)
 THEN RAISE EXCEPTION 'Accounts or owned project unavailable'; END IF;
 IF NOT EXISTS (SELECT FROM public."PlatformBusiness" WHERE id=r.business) THEN
   IF r.mode<>'prepare' THEN RAISE EXCEPTION 'Prepare business before entitlement review'; END IF;
   INSERT INTO public."PlatformBusiness"(id,"ownerId") VALUES(r.business,r.owner_id);
   INSERT INTO public."PlatformBusinessMember"("businessId","userId",role) VALUES(r.business,r.owner_id,'owner');
   INSERT INTO public."PlatformBusinessResource"("businessId",kind,"resourceId") VALUES(r.business,'workspace',r.business);
   INSERT INTO public."PlatformBusinessAudit"(id,"businessId","actorId",operation,detail)
    VALUES(gen_random_uuid(),r.business,r.operator,'mail.prepare',jsonb_build_object('owner',r.owner_id));
 END IF;
 IF NOT EXISTS (SELECT FROM public."PlatformBusiness" b JOIN public."PlatformBusinessMember" m ON m."businessId"=b.id
      WHERE b.id=r.business AND b."ownerId"=r.owner_id AND m."userId"=r.owner_id AND m.role='owner' AND m."revokedAt" IS NULL)
 THEN RAISE EXCEPTION 'Inactive business ownership'; END IF;
 IF r.mode='prepare' THEN RETURN; END IF;
 -- Require exact equality with the reviewed set, including optional Mail resources.
 IF jsonb_typeof(r.sources)<>'array' OR jsonb_array_length(r.sources) NOT BETWEEN 1 AND 256 OR
   ARRAY(SELECT jsonb_array_elements_text(r.sources) ORDER BY 1) IS DISTINCT FROM
   ARRAY(SELECT DISTINCT g."sourceKey"::text FROM public."PlatformResourceGrant" g
      WHERE g."businessId"=r.business AND g."userId"=r.owner_id AND left(g.resource::text,8)='mail_v1_'
      AND g."revokedAt" IS NULL AND g."startsAt"<=timezone('UTC',now()) AND g."endsAt">timezone('UTC',now()) ORDER BY 1)
 THEN RAISE EXCEPTION 'Payments entitlement review mismatch'; END IF;
 IF NOT EXISTS (SELECT FROM public."PlatformBusinessPermission"
    WHERE "businessId"=r.business AND "userId"=r.owner_id AND kind='workspace' AND "resourceId"=r.business AND permission='mail.open')
 OR (SELECT count(*) FROM (SELECT g.resource FROM public."PlatformResourceGrant" g
    JOIN public."PlatformResourceAccount" a USING ("userId",resource)
    WHERE g."businessId"=r.business AND g."userId"=r.owner_id AND a."meteredAt" IS NOT NULL
      AND g.resource IN ('mail_v1_storage_bytes','mail_v1_mailboxes') AND g."revokedAt" IS NULL
      AND g."startsAt"<=timezone('UTC',now()) AND g."endsAt">timezone('UTC',now())
    GROUP BY g.resource HAVING sum(g.units)>0) included)<>2
 OR NOT public.platform_bind_owned_project(r.business,r.owner_id,r.project,r.operator)
 THEN RAISE EXCEPTION 'Missing active ownership or Mail entitlement'; END IF;
 suffix:=left(encode(sha256(convert_to(r.business,'UTF8')),'hex'),32);
 existing:=EXISTS(SELECT FROM public."MailTenant" WHERE id=r.business);
 IF r.mode='activate' AND NOT existing THEN RAISE EXCEPTION 'Missing enrollment'; END IF;
 IF existing AND NOT EXISTS(SELECT FROM public."MailTenant" WHERE id=r.business AND "ownerId"=r.owner_id
     AND "runtimeLogin"='zoe_mail_tenant_'||suffix AND "outboxLogin"='zoe_mail_events_'||suffix)
 THEN RAISE EXCEPTION 'Tenant binding conflict'; END IF;
 FOREACH grp IN ARRAY ARRAY['zoe_mail_runtime','zoe_mail_outbox'] LOOP
   login:=CASE WHEN grp='zoe_mail_runtime' THEN 'zoe_mail_tenant_' ELSE 'zoe_mail_events_' END||suffix;
   IF NOT existing THEN
     EXECUTE format('CREATE ROLE %I LOGIN PASSWORD NULL INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 8',login);
     EXECUTE format('GRANT %I TO %I WITH INHERIT TRUE, SET FALSE, ADMIN FALSE',grp,login);
   END IF;
   IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname=login AND rolcanlogin AND rolinherit AND rolconnlimit=8
     AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolbypassrls OR rolreplication))
     OR NOT pg_has_role(login,grp,'MEMBER')
     OR EXISTS (SELECT FROM pg_auth_members m WHERE m.member=login::regrole
       AND (roleid<>grp::regrole OR admin_option OR set_option OR NOT inherit_option))
     OR EXISTS (SELECT FROM pg_class c WHERE relnamespace='public'::regnamespace AND relkind IN ('r','p','v','m','f')
       AND (relowner=login::regrole OR
       (has_any_column_privilege(login,c.oid,'SELECT,INSERT,UPDATE,REFERENCES') AND NOT has_any_column_privilege(grp,c.oid,'SELECT,INSERT,UPDATE,REFERENCES'))))
   THEN RAISE EXCEPTION 'Unsafe tenant login'; END IF;
 END LOOP;
 IF NOT existing THEN
   INSERT INTO public."MailTenant"(id,"ownerId","runtimeLogin","outboxLogin",enabled)
     VALUES (r.business,r.owner_id,'zoe_mail_tenant_'||suffix,'zoe_mail_events_'||suffix,false);
 END IF;
 INSERT INTO public."MailProject" ("tenantId","projectId") VALUES (r.business,r.project) ON CONFLICT ("tenantId","projectId") DO NOTHING;
 IF FOUND OR NOT existing THEN
   INSERT INTO public."PlatformBusinessAudit"(id,"businessId","actorId",operation,detail)
    VALUES(gen_random_uuid(),r.business,r.operator,'mail.provision',jsonb_build_object('projectId',r.project));
 END IF;
 IF r.mode='activate' THEN
    UPDATE public."MailTenant" SET enabled=true WHERE id=r.business AND NOT enabled;
    IF FOUND THEN
      INSERT INTO public."PlatformBusinessAudit"(id,"businessId","actorId",operation,detail)
       VALUES(gen_random_uuid(),r.business,r.operator,'mail.activate',jsonb_build_object('projectId',r.project));
    END IF;
 END IF;
END $$;
\if :{?first_approval}
\ir first-complimentary.sql
\endif
COMMIT;
