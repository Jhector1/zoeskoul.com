\set ON_ERROR_STOP on
-- Only the signed operator entry point supplies these variables. Not a migration.
BEGIN ISOLATION LEVEL READ COMMITTED;
SET LOCAL search_path=pg_catalog,public;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
CREATE TEMP TABLE mailbox_approval ON COMMIT DROP AS
 SELECT :'approval'::jsonb AS doc, :'approval_sha'::text AS digest;
DO $$
DECLARE a record; b constant text:='mail-cmm4e0fzz000004lbjxylgocg';
 own constant text:='cmm4e0fzz000004lbjxylgocg';
 admin constant text:='cmm1lyxhq000004l5b2usfqs0';
 project constant text:='cmy0lkeh400030jp8oxrp67v5';
 original record; finish timestamp; started timestamp;
 item record; grant_key text; ticket uuid:=gen_random_uuid();
 old_resources text[]:=ARRAY['mail_v1_audiences','mail_v1_contacts','mail_v1_mailboxes','mail_v1_storage_bytes','mail_v1_subscribers'];
 added_resources text[]:=ARRAY['mail_v1_attachment_bytes','mail_v1_business_sends','mail_v1_history_messages','mail_v1_provider_connections','mail_v1_sync_messages'];
BEGIN
 SELECT * INTO STRICT a FROM pg_temp.mailbox_approval;
 IF current_database()<>'zoeskoul' OR current_user<>session_user OR session_user<>'postgres'
 OR current_setting('server_version_num')::int/10000<>17 OR pg_is_in_recovery()
 OR a.doc->>'cluster' IS DISTINCT FROM (SELECT system_identifier::text FROM pg_control_system())
 OR a.doc->>'kind' IS DISTINCT FROM 'first-mailbox-extension-v1'
 OR a.doc->>'business' IS DISTINCT FROM b OR a.doc->>'owner' IS DISTINCT FROM own
 OR a.doc->>'administrator' IS DISTINCT FROM admin OR a.doc->>'project' IS DISTINCT FROM project
 OR a.digest !~ '^[0-9a-f]{64}$' OR a.doc->'correspondence' IS DISTINCT FROM 'true'::jsonb
 OR a.doc->>'paymentGeneration' !~ '^[1-9][0-9]*$'
 OR jsonb_typeof(a.doc->'units') IS DISTINCT FROM 'object'
 OR ARRAY(SELECT jsonb_object_keys(a.doc->'units') ORDER BY 1) IS DISTINCT FROM added_resources
 THEN RAISE EXCEPTION 'MAILBOX_EXTENSION_SCOPE'; END IF;
 -- Use the same admission and owner fence as the original grant and plan reconciliation.
 IF public.payment_enter('platform',ticket,'payment','live',a.doc->>'paymentGeneration',a.doc->>'cluster','zoeskoul') IS DISTINCT FROM 'payment'
 THEN RAISE EXCEPTION 'MAILBOX_EXTENSION_PAYMENT_FENCE'; END IF;
 PERFORM pg_advisory_xact_lock(21003,hashtext(own));
 PERFORM pg_advisory_xact_lock(21001,hashtext(b));
 PERFORM 1 FROM public."PlatformBusiness" x JOIN public."PlatformBusinessMember" m ON m."businessId"=x.id
 JOIN public."MailTenant" t ON t.id=x.id
 WHERE x.id=b AND x."ownerId"=own AND m."userId"=own AND m.role='owner' AND m."revokedAt" IS NULL
 AND t."ownerId"=own AND t.enabled AND t."runtimeLogin"='zoe_mail_tenant_'||left(encode(sha256(convert_to(b,'UTF8')),'hex'),32)
 AND t."outboxLogin"='zoe_mail_events_'||left(encode(sha256(convert_to(b,'UTF8')),'hex'),32)
 FOR UPDATE OF x,m,t;
 IF NOT FOUND THEN RAISE EXCEPTION 'MAILBOX_EXTENSION_OWNER'; END IF;
 IF NOT EXISTS(SELECT FROM public."User" u JOIN public."Account" k ON k."userId"=u.id WHERE u.id=admin AND 'admin'=ANY(u.roles) AND k.provider='keycloak' AND k."providerAccountId"<>'' FOR SHARE OF u,k)
 OR NOT EXISTS(SELECT FROM public."Account" k JOIN public."ZoeBuildGenerationAccountAuthority" e USING ("userId") WHERE k."userId"=own AND k.provider='keycloak' AND k."providerAccountId"<>'' AND e.epoch IS NOT NULL FOR SHARE OF k,e)
 OR NOT EXISTS(SELECT FROM public."BuildProject" p JOIN public."CodeProject" c ON c.id=p."codeProjectId" JOIN public."PlatformBusinessResource" r ON r.kind='project' AND r."resourceId"=p.id AND r."businessId"=b WHERE p.id=project AND c."ownerId"=own AND c."archivedAt" IS NULL AND p.status<>'archived' FOR SHARE OF p,c,r)
 OR NOT EXISTS(SELECT FROM public."PlatformBusinessPermission" p WHERE p."businessId"=b AND p."userId"=own AND p.kind='workspace' AND p."resourceId"=b AND p.permission='mail.open')
 OR EXISTS(SELECT FROM public."AiCreditWallet" w WHERE w."userId"=own AND w."riskFrozenAt" IS NOT NULL)
 THEN RAISE EXCEPTION 'MAILBOX_EXTENSION_IDENTITY'; END IF;
 SELECT detail,"createdAt" INTO STRICT original FROM public."PlatformBusinessAudit" WHERE "businessId"=b AND operation='mail.complimentary';
 IF original.detail->>'sha256' IS DISTINCT FROM a.doc->>'originalApprovalSha'
 OR original.detail->'request'->>'kind' IS DISTINCT FROM 'complimentary-mail-workspace-v1'
 OR original.detail->'request'->'outbound' IS DISTINCT FROM 'false'::jsonb
 OR original.detail->'request'->>'owner' IS DISTINCT FROM own
 THEN RAISE EXCEPTION 'MAILBOX_EXTENSION_ORIGINAL_APPROVAL'; END IF;
 started:=timezone('UTC',clock_timestamp())::timestamp(3);
 finish:=(a.doc->>'expires')::timestamptz AT TIME ZONE 'UTC';
 IF finish IS NULL OR NOT isfinite(finish) OR finish<=started OR finish>started+interval '90 days'
 OR finish>((original.detail->'request'->>'expires')::timestamptz AT TIME ZONE 'UTC')
 THEN RAISE EXCEPTION 'MAILBOX_EXTENSION_EXPIRY'; END IF;
 -- One-time extension only. A retry, revocation, history or conflict requires review;
 -- it must never restore or renew an allowance. Preserve original grant evidence.
 IF EXISTS(SELECT FROM public."PlatformBusinessAudit" WHERE "businessId"=b AND operation='mail.first-mailbox-extension')
 OR EXISTS(SELECT FROM public."PlatformBusinessPermission" WHERE "businessId"=b AND "userId"=own AND kind='workspace' AND "resourceId"=b AND permission='mail.connect')
 OR EXISTS(SELECT FROM public."PlatformResourceGrant" WHERE "userId"=own AND resource::text=ANY(added_resources))
 OR EXISTS(SELECT FROM public."PlatformResourceGrant" WHERE "businessId"=b AND left(resource::text,8)='mail_v1_' AND ("userId"<>own OR NOT (resource::text=ANY(old_resources))))
 OR EXISTS(SELECT FROM public."MailBox" WHERE "tenantId"=b)
 OR EXISTS(SELECT FROM public."MailDelivery" WHERE "tenantId"=b AND status IN ('queued','submitting','uncertain'))
 THEN RAISE EXCEPTION 'MAILBOX_EXTENSION_HISTORY_REVIEW'; END IF;
 -- Take canonical account locks in sorted order before reading the grants.
 FOR item IN SELECT u.resource FROM unnest(old_resources||added_resources) AS u(resource) ORDER BY u.resource LOOP
   IF item.resource=ANY(added_resources) THEN
     INSERT INTO public."PlatformResourceAccount"("userId",resource,"meteredAt","updatedAt") VALUES(own,item.resource::public."PlatformResourceKey",started,started) ON CONFLICT ("userId",resource) DO NOTHING;
   END IF;
   PERFORM 1 FROM public."PlatformResourceAccount" WHERE "userId"=own AND resource::text=item.resource AND "meteredAt" IS NOT NULL FOR UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION 'MAILBOX_EXTENSION_UNMETERED'; END IF;
 END LOOP;
 FOR item IN SELECT u.resource FROM unnest(old_resources) AS u(resource) ORDER BY u.resource LOOP
     IF NOT EXISTS(SELECT FROM public."PlatformResourceGrant" g WHERE g."sourceKey"='complimentary:'||b||':'||item.resource
      AND g."businessId"=b AND g."userId"=own AND g.resource::text=item.resource
      AND g.units::text=(original.detail->'request'->'units'->>item.resource)
      AND g."startsAt"=original."createdAt" AND g."startsAt"<=started AND g."revokedAt" IS NULL AND g."endsAt">=finish
      AND g."endsAt"=((original.detail->'request'->>'expires')::timestamptz AT TIME ZONE 'UTC') FOR SHARE)
     OR (SELECT count(*) FROM public."PlatformResourceGrant" WHERE "businessId"=b AND resource::text=item.resource)<>1
     THEN RAISE EXCEPTION 'MAILBOX_EXTENSION_ORIGINAL_GRANT_DRIFT'; END IF;
 END LOOP;
 -- Recheck absence after locks to reject concurrent grant issuance.
 IF EXISTS(SELECT FROM public."PlatformResourceGrant" WHERE "userId"=own AND resource::text=ANY(added_resources))
 THEN RAISE EXCEPTION 'MAILBOX_EXTENSION_CONCURRENT_GRANT'; END IF;
 FOR item IN SELECT key,value FROM jsonb_each_text(a.doc->'units') ORDER BY key LOOP
   IF item.value IS NULL OR item.value !~ '^[1-9][0-9]{0,7}$' OR item.value::bigint>(CASE item.key WHEN 'mail_v1_attachment_bytes' THEN 3000000 WHEN 'mail_v1_provider_connections' THEN 1 WHEN 'mail_v1_business_sends' THEN 100 WHEN 'mail_v1_history_messages' THEN 500 ELSE 50 END)
   THEN RAISE EXCEPTION 'MAILBOX_EXTENSION_LIMIT'; END IF;
   grant_key:='mail-first-extension:v1:'||a.digest||':'||item.key;
   INSERT INTO public."PlatformResourceGrant"(id,"businessId","userId",resource,"sourceKey",units,"startsAt","endsAt")
    VALUES(gen_random_uuid()::text,b,own,item.key::public."PlatformResourceKey",grant_key,item.value::bigint,started,finish);
 END LOOP;
 INSERT INTO public."PlatformBusinessPermission"("businessId","userId",kind,"resourceId",permission) VALUES(b,own,'workspace',b,'mail.connect');
 INSERT INTO public."PlatformBusinessAudit"(id,"businessId","actorId",operation,detail)
 VALUES(gen_random_uuid(),b,admin,'mail.first-mailbox-extension',jsonb_build_object('sha256',a.digest,'request',a.doc));
 IF NOT public.payment_leave(ticket) THEN RAISE EXCEPTION 'MAILBOX_EXTENSION_PAYMENT_LOST'; END IF;
END $$;
-- Rehearsal only. A reviewed successor must separately authorize live issuance.
ROLLBACK;
