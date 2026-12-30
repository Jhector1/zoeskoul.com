-- Included by provision.sql. The controller verifies the signed, fixed-scope
-- approval before opening this transaction. Never renew or restore a revoked grant.
CREATE TEMP TABLE mail_approval ON COMMIT DROP AS
 SELECT :'first_approval'::jsonb AS doc, :'approval_sha'::text AS digest;
DO $$
DECLARE r record; a record; item record; evidence jsonb; prior jsonb;
        finish timestamp; started timestamp; source text; grant_row record; ticket uuid:=gen_random_uuid();
BEGIN
 SELECT * INTO STRICT r FROM pg_temp.mail_request;
 SELECT * INTO STRICT a FROM pg_temp.mail_approval;
 IF r.owner_id<>'cmm4e0fzz000004lbjxylgocg' OR r.project<>'cmy0lkeh400030jp8oxrp67v5'
    OR r.business<>'mail-'||r.owner_id OR a.doc->>'owner' IS DISTINCT FROM r.owner_id
    OR a.doc->>'project' IS DISTINCT FROM r.project OR a.doc->>'business' IS DISTINCT FROM r.business
    OR a.doc->>'kind' IS DISTINCT FROM 'complimentary-mail-workspace-v1'
    OR a.doc->'outbound' IS DISTINCT FROM 'false'::jsonb OR a.digest !~ '^[0-9a-f]{64}$'
    OR NOT EXISTS(SELECT FROM public."User" u JOIN public."Account" a1 ON a1."userId"=u.id
       WHERE u.id=a.doc->>'administrator' AND u.id<>r.owner_id AND 'admin'=ANY(u.roles)
       AND a1.provider='keycloak' AND a1."providerAccountId"<>'' FOR SHARE OF u,a1)
    OR NOT EXISTS(SELECT FROM public."PlatformBusinessResource"
       WHERE "businessId"=r.business AND kind='workspace' AND "resourceId"=r.business)
 THEN RAISE EXCEPTION 'Mail approval authority unavailable'; END IF;
 -- Admit the ledger transaction only under the signed, active platform generation.
 -- No provider, checkout, subscription or payment credential is involved.
 IF public.payment_enter('platform',ticket,'payment','live',a.doc->>'paymentGeneration',r.cluster,r.db)
      IS DISTINCT FROM 'payment'
 THEN RAISE EXCEPTION 'Payments authority unavailable'; END IF;
 PERFORM 1 FROM public."PlatformBusiness" b JOIN public."PlatformBusinessMember" m ON m."businessId"=b.id
    WHERE b.id=r.business AND b."ownerId"=r.owner_id AND m."userId"=r.owner_id AND m.role='owner'
      AND m."revokedAt" IS NULL FOR UPDATE OF b,m;
 IF NOT FOUND THEN RAISE EXCEPTION 'Mail owner unavailable'; END IF;
 PERFORM 1 FROM public."Account" x JOIN public."ZoeBuildGenerationAccountAuthority" e USING ("userId")
    WHERE x."userId"=r.owner_id AND x.provider='keycloak' AND x."providerAccountId"<>'' AND e.epoch IS NOT NULL
    FOR SHARE OF x,e;
 IF NOT FOUND THEN RAISE EXCEPTION 'Mail identity unavailable'; END IF;
 finish:=(a.doc->>'expires')::timestamptz AT TIME ZONE 'UTC';
 IF finish IS NULL OR finish<=timezone('UTC',clock_timestamp()) OR NOT isfinite(finish)
    OR jsonb_typeof(a.doc->'units') IS DISTINCT FROM 'object'
    OR NOT (a.doc->'units' ?& ARRAY['mail_v1_storage_bytes','mail_v1_mailboxes'])
 THEN RAISE EXCEPTION 'Missing or expired Mail approval'; END IF;
 evidence:=jsonb_build_object('sha256',a.digest,'request',a.doc);
 SELECT detail,"createdAt" INTO prior,started FROM public."PlatformBusinessAudit"
   WHERE "businessId"=r.business AND operation='mail.complimentary';
 IF prior IS NULL THEN
   IF r.mode<>'prepare' OR EXISTS (SELECT FROM public."MailTenant" WHERE "ownerId"=r.owner_id)
      OR EXISTS (SELECT FROM public."PlatformBusiness" WHERE "ownerId"=r.owner_id AND id<>r.business)
      OR EXISTS (SELECT FROM public."PlatformResourceGrant" WHERE "userId"=r.owner_id AND left(resource::text,8)='mail_v1_')
      OR EXISTS (SELECT FROM public."PlatformBusinessPermission" WHERE "businessId"=r.business)
   THEN RAISE EXCEPTION 'Expected first Mail enrollment'; END IF;
   started:=timezone('UTC',transaction_timestamp())::timestamp(3);
   INSERT INTO public."PlatformBusinessAudit"(id,"businessId","actorId",operation,detail,"createdAt")
     VALUES(gen_random_uuid(),r.business,a.doc->>'administrator','mail.complimentary',evidence,started);
   INSERT INTO public."PlatformBusinessPermission"("businessId","userId",kind,"resourceId",permission)
     SELECT r.business,r.owner_id,'workspace',r.business,p FROM unnest(ARRAY['mail.open','mail.contacts','mail.marketing']) p;
 ELSIF prior IS DISTINCT FROM evidence OR
    (SELECT count(*) FROM public."PlatformBusinessAudit" WHERE "businessId"=r.business AND operation='mail.complimentary')<>1 OR
    (SELECT count(*) FROM public."PlatformBusinessPermission" WHERE "businessId"=r.business AND "userId"=r.owner_id
      AND kind='workspace' AND "resourceId"=r.business AND permission IN ('mail.open','mail.contacts','mail.marketing'))<>3
 THEN RAISE EXCEPTION 'Approval or permission drift'; END IF;
 -- Same sorted row locks as lockPlatformResourceAccount in the Payments ledger.
 FOR item IN SELECT key,value FROM jsonb_each_text(a.doc->'units') ORDER BY key LOOP
   IF item.key NOT IN ('mail_v1_mailboxes','mail_v1_storage_bytes','mail_v1_contacts','mail_v1_audiences','mail_v1_subscribers')
      OR item.value IS NULL OR item.value !~ '^[1-9][0-9]{0,15}$' OR item.value::bigint>9007199254740991
   THEN RAISE EXCEPTION 'Unsupported complimentary resource'; END IF;
   source:='complimentary:'||r.business||':'||item.key;
   IF prior IS NULL THEN
     INSERT INTO public."PlatformResourceAccount"("userId",resource,"meteredAt","updatedAt")
       VALUES(r.owner_id,item.key::public."PlatformResourceKey",started,started)
       ON CONFLICT ("userId",resource) DO NOTHING;
   END IF;
   PERFORM 1 FROM public."PlatformResourceAccount" WHERE "userId"=r.owner_id
     AND resource=item.key::public."PlatformResourceKey" AND "meteredAt" IS NOT NULL FOR UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION 'Mail account unavailable'; END IF;
   IF prior IS NULL THEN
     INSERT INTO public."PlatformResourceGrant"(id,"businessId","userId",resource,"sourceKey",units,"startsAt","endsAt")
       VALUES(gen_random_uuid()::text,r.business,r.owner_id,item.key::public."PlatformResourceKey",source,item.value::bigint,started,finish);
   END IF;
   SELECT * INTO STRICT grant_row FROM public."PlatformResourceGrant" WHERE "sourceKey"=source FOR SHARE;
   IF grant_row."businessId" IS DISTINCT FROM r.business OR grant_row."userId"<>r.owner_id OR
      grant_row.resource::text<>item.key OR grant_row.units<>item.value::bigint OR
      grant_row."startsAt"<>started OR grant_row."endsAt" IS DISTINCT FROM finish OR grant_row."revokedAt" IS NOT NULL
   THEN RAISE EXCEPTION 'Complimentary grant drift'; END IF;
 END LOOP;
 IF EXISTS (SELECT FROM public."PlatformResourceGrant" WHERE "businessId"=r.business AND left(resource::text,8)='mail_v1_'
       AND NOT (r.sources ? "sourceKey")) OR
    EXISTS(SELECT FROM public."MailDelivery" WHERE "tenantId"=r.business AND status IN ('queued','submitting','uncertain'))
 THEN RAISE EXCEPTION 'Unexpected entitlement or pending outbound work'; END IF;
 IF NOT public.payment_leave(ticket) THEN RAISE EXCEPTION 'Payments admission lost'; END IF;
END $$;
