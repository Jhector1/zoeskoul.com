BEGIN;
-- Capacity deferrals do not consume an operational retry or create credentials.
CREATE FUNCTION public.mail_defer_activation(b text, token uuid) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH deferred AS (
 UPDATE public."MailActivation" SET state='pending',lease=NULL,due=now()+interval '1 minute',
 attempts=greatest(0,attempts-1)
 WHERE business=b AND state='starting' AND lease=token AND due>clock_timestamp() RETURNING 1
 ) SELECT EXISTS(SELECT FROM deferred)
$$;

-- Private repair only, after review. A second request cannot reset a live claim.
CREATE FUNCTION public.mail_retry_activation(b text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(21002,hashtext(b));
 IF NOT public.mail_eligible(b) OR EXISTS(SELECT FROM public."MailTenant" WHERE id=b AND enabled)
 OR NOT EXISTS(SELECT FROM public."PlatformBusiness" WHERE id=b AND b='mail-'||"ownerId") THEN RETURN false; END IF;
 UPDATE public."MailActivation" SET state='pending',lease=NULL,attempts=0,due=now()
 WHERE business=b AND state='failed' AND due<=now() AND lease IS NULL;
 IF NOT FOUND THEN RETURN false; END IF;
 INSERT INTO public."PlatformBusinessAudit"(id,"businessId","actorId",operation,detail)
 VALUES(gen_random_uuid(),b,session_user,'mail.retry','{}');
 RETURN true;
END $$;

-- No tenant data. Select only the authoritative active generation of an
-- automatically managed personal workspace, including during restart repair.
CREATE FUNCTION public.mail_active_runtime(selector text) RETURNS text
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT t.id FROM public."MailActivation" j JOIN public."MailTenant" t ON t.id=j.business
 JOIN public."PlatformBusiness" b ON b.id=t.id AND b."ownerId"=t."ownerId"
 WHERE j.state='ready' AND j.lease IS NULL AND t.enabled AND t.id='mail-'||t."ownerId"
 AND t."runtimeLogin"='zoe_mail_tenant_'||selector AND public.mail_eligible(t.id)
 AND selector=left(encode(sha256(convert_to(t.id,'UTF8')),'hex'),32)
$$;
REVOKE ALL ON FUNCTION public.mail_defer_activation(text,uuid),public.mail_retry_activation(text),public.mail_active_runtime(text) FROM PUBLIC;
COMMIT;
