BEGIN;
-- Inventory is read-only metadata. Audit proves exact bytes without returning
-- pending payload contents. Normal read grants still require verifiedAt.
ALTER TABLE public."ZoeStorageMailGrant" DROP CONSTRAINT "ZoeStorageMailGrant_operation_check";
ALTER TABLE public."ZoeStorageMailGrant" ADD CONSTRAINT "ZoeStorageMailGrant_operation_check"
 CHECK (operation IN ('read','put','inventory','audit'));
CREATE OR REPLACE FUNCTION public.mail_storage_live(g public."ZoeStorageMailGrant") RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT (g).expires > clock_timestamp() AND (CASE WHEN (g).operation='inventory' THEN EXISTS (
   SELECT 1 FROM public."MailTenant" t WHERE t.id=(g)."tenantId" AND t.enabled AND t."runtimeLogin"=(g)."runtimeLogin"
     AND NOT EXISTS (SELECT 1 FROM public."MailPrivateObject" o WHERE o."tenantId"=t.id AND o.namespace<>(g).namespace)
 ) ELSE EXISTS (
   SELECT 1 FROM public."MailTenant" t JOIN public."MailPrivateObject" o ON o."tenantId"=t.id
   WHERE t.id=(g)."tenantId" AND t.enabled AND t."runtimeLogin"=(g)."runtimeLogin"
     AND o."objectKey"=(g)."objectKey" AND o.namespace=(g).namespace AND o.kind=(g).kind
     AND o.sha256=(g).sha256 AND o."byteLength"=(g)."byteLength"
     AND ((g).operation IN ('put','audit') OR ((g).operation='read' AND o."verifiedAt" IS NOT NULL))
 ) END)
$$;
REVOKE ALL ON FUNCTION public.mail_storage_live(public."ZoeStorageMailGrant") FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.mail_storage_issue(p_tenant text,p_key text,p_namespace text,p_kind text,
 p_digest text,p_bytes integer,p_operation text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE token uuid := gen_random_uuid();
BEGIN
  IF p_operation IS NULL OR p_operation NOT IN ('read','put','audit') THEN RETURN NULL; END IF;
  INSERT INTO public."ZoeStorageMailGrant" ("tokenHash","tenantId","runtimeLogin","objectKey",namespace,kind,sha256,"byteLength",operation,expires)
  SELECT encode(sha256(convert_to(token::text,'UTF8')),'hex'),t.id,t."runtimeLogin",o."objectKey",o.namespace,o.kind,o.sha256,o."byteLength",p_operation,clock_timestamp()+interval '2 minutes'
  FROM public."MailTenant" t JOIN public."MailPrivateObject" o ON o."tenantId"=t.id
  WHERE t.id=p_tenant AND t.enabled AND t."runtimeLogin"=session_user
    AND o."objectKey"=p_key AND o.namespace=p_namespace AND o.kind=p_kind AND o.sha256=p_digest AND o."byteLength"=p_bytes
    AND (p_operation IN ('put','audit') OR o."verifiedAt" IS NOT NULL);
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN token;
END $$;
REVOKE ALL ON FUNCTION public.mail_storage_issue(text,text,text,text,text,integer,text) FROM PUBLIC;


CREATE FUNCTION public.mail_storage_inventory_issue(p_tenant text,p_namespace text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE token uuid := gen_random_uuid();
BEGIN
 IF p_namespace IS NULL OR p_namespace !~ '^[0-9a-f]{32}/zoemail-r2(-[a-z0-9]+)*$' THEN RETURN NULL; END IF;
 INSERT INTO public."ZoeStorageMailGrant" ("tokenHash","tenantId","runtimeLogin","objectKey",namespace,kind,sha256,"byteLength",operation,expires)
 SELECT encode(sha256(convert_to(token::text,'UTF8')),'hex'),t.id,t."runtimeLogin",'',p_namespace,'message','',0,'inventory',clock_timestamp()+interval '2 minutes'
 FROM public."MailTenant" t WHERE t.id=p_tenant AND t.enabled AND t."runtimeLogin"=session_user
   AND NOT EXISTS (SELECT 1 FROM public."MailPrivateObject" o WHERE o."tenantId"=t.id AND o.namespace<>p_namespace);
 IF NOT FOUND THEN RETURN NULL; END IF;
 RETURN token;
END $$;
REVOKE ALL ON FUNCTION public.mail_storage_inventory_issue(text,text) FROM PUBLIC;
COMMIT;
