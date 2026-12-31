BEGIN;
-- A bearer is issued only by the existing tenant login, never by a caller
-- asserting a tenant identifier. Store a hash, not the bearer itself. This
-- table conveys no new object ownership, billing or lifecycle authority.
CREATE TABLE public."ZoeStorageMailGrant" (
  "tokenHash" varchar(64) PRIMARY KEY CHECK ("tokenHash" ~ '^[0-9a-f]{64}$'),
  "tenantId" text NOT NULL,
  "runtimeLogin" varchar(63) NOT NULL,
  "objectKey" text NOT NULL,
  namespace text NOT NULL,
  kind text NOT NULL,
  sha256 text NOT NULL,
  "byteLength" integer NOT NULL,
  operation text NOT NULL CHECK (operation IN ('read','put')),
  expires timestamptz NOT NULL,
  "claimedAt" timestamptz
);
CREATE INDEX "ZoeStorageMailGrant_expires_idx" ON public."ZoeStorageMailGrant"(expires);
REVOKE ALL ON public."ZoeStorageMailGrant" FROM PUBLIC;

-- Private helper; only the definer functions below can call it. Always read
-- the current tenant and exact journal row. No access to message contents.
CREATE FUNCTION public.mail_storage_live(g public."ZoeStorageMailGrant") RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT (g).expires > clock_timestamp() AND EXISTS (
   SELECT 1 FROM public."MailTenant" t JOIN public."MailPrivateObject" o ON o."tenantId"=t.id
   WHERE t.id=(g)."tenantId" AND t.enabled AND t."runtimeLogin"=(g)."runtimeLogin"
     AND o."objectKey"=(g)."objectKey" AND o.namespace=(g).namespace AND o.kind=(g).kind
     AND o.sha256=(g).sha256 AND o."byteLength"=(g)."byteLength"
     AND ((g).operation='put' OR ((g).operation='read' AND o."verifiedAt" IS NOT NULL))
 )
$$;
REVOKE ALL ON FUNCTION public.mail_storage_live(public."ZoeStorageMailGrant") FROM PUBLIC;

CREATE FUNCTION public.mail_storage_issue(p_tenant text,p_key text,p_namespace text,p_kind text,
 p_digest text,p_bytes integer,p_operation text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE token uuid := gen_random_uuid();
BEGIN
  IF p_operation IS NULL OR p_operation NOT IN ('read','put') THEN RETURN NULL; END IF;
  INSERT INTO public."ZoeStorageMailGrant" ("tokenHash","tenantId","runtimeLogin","objectKey",namespace,kind,sha256,"byteLength",operation,expires)
  SELECT encode(sha256(convert_to(token::text,'UTF8')),'hex'),t.id,t."runtimeLogin",o."objectKey",o.namespace,o.kind,o.sha256,o."byteLength",p_operation,clock_timestamp()+interval '2 minutes'
  FROM public."MailTenant" t JOIN public."MailPrivateObject" o ON o."tenantId"=t.id
  WHERE t.id=p_tenant AND t.enabled AND t."runtimeLogin"=session_user
    AND o."objectKey"=p_key AND o.namespace=p_namespace AND o.kind=p_kind AND o.sha256=p_digest AND o."byteLength"=p_bytes
    AND (p_operation='put' OR o."verifiedAt" IS NOT NULL);
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN token;
END $$;
REVOKE ALL ON FUNCTION public.mail_storage_issue(text,text,text,text,text,integer,text) FROM PUBLIC;

-- The storage role can claim exactly once, for the original operation. A
-- concurrent replay cannot pass the conditional UPDATE. Callers may obtain a
-- fresh ticket only through the same tenant login and current journal row.
CREATE FUNCTION public.mail_storage_claim(p_token uuid,p_operation text)
RETURNS TABLE("tenantId" text,"objectKey" text,namespace text,kind text,sha256 text,"byteLength" integer)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 UPDATE public."ZoeStorageMailGrant" g SET "claimedAt"=clock_timestamp()
 WHERE session_user='zoestorage_runtime' AND g."tokenHash"=encode(sha256(convert_to(p_token::text,'UTF8')),'hex')
   AND g.operation=p_operation AND g."claimedAt" IS NULL AND public.mail_storage_live(g)
 RETURNING g."tenantId",g."objectKey",g.namespace,g.kind,g.sha256,g."byteLength"
$$;
REVOKE ALL ON FUNCTION public.mail_storage_claim(uuid,text) FROM PUBLIC;

-- Recheck before/after external I/O. This cannot undo an already committed
-- immutable PUT; the existing pending journal and retained source bytes are
-- still the sole recovery evidence. Never attach on a failed recheck.
CREATE FUNCTION public.mail_storage_check(p_token uuid,p_operation text) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT session_user='zoestorage_runtime' AND EXISTS (
   SELECT 1 FROM public."ZoeStorageMailGrant" g
   WHERE g."tokenHash"=encode(sha256(convert_to(p_token::text,'UTF8')),'hex')
     AND g.operation=p_operation AND g."claimedAt" IS NOT NULL AND public.mail_storage_live(g)
 )
$$;
REVOKE ALL ON FUNCTION public.mail_storage_check(uuid,text) FROM PUBLIC;

CREATE FUNCTION public.mail_storage_prune() RETURNS integer
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH removed AS (
   DELETE FROM public."ZoeStorageMailGrant" g WHERE session_user='zoestorage_runtime'
     AND g."tokenHash" IN (SELECT t."tokenHash" FROM public."ZoeStorageMailGrant" t
       WHERE t.expires<=clock_timestamp() ORDER BY t.expires LIMIT 5000 FOR UPDATE SKIP LOCKED)
     AND g.expires<=clock_timestamp() RETURNING 1
 ) SELECT count(*)::integer FROM removed
$$;
REVOKE ALL ON FUNCTION public.mail_storage_prune() FROM PUBLIC;
COMMIT;
