-- Run only at the end of the disposable storage_upgrade rehearsal. No actual
-- object-store requests, credentials, or persistent fixture mutations.
BEGIN;
CREATE ROLE storage_mail_fixture_a LOGIN IN ROLE zoe_mail_runtime;
CREATE ROLE storage_mail_fixture_b LOGIN IN ROLE zoe_mail_runtime;
INSERT INTO public."MailTenant"(id,"ownerId","runtimeLogin",enabled) VALUES
 ('storage-grant-a','owner','storage_mail_fixture_a',true),
 ('storage-grant-b','owner','storage_mail_fixture_b',true);
INSERT INTO public."MailPrivateObject"("tenantId","objectKey",namespace,kind,sha256,"byteLength","verifiedAt")
 SELECT tenant,'mail-private/v1/'||encode(sha256(convert_to(tenant,'UTF8')),'hex')||'/message/'||digest,
        repeat('a',32)||'/zoemail-r2-test','message',digest,7,verified
 FROM (VALUES ('storage-grant-a',repeat('b',64),now()::timestamp),
              ('storage-grant-a',repeat('c',64),NULL::timestamp),
              ('storage-grant-b',repeat('d',64),now()::timestamp)) f(tenant,digest,verified);
SELECT "objectKey" AS verified_key,namespace AS fixture_namespace,sha256 AS verified_digest FROM public."MailPrivateObject" WHERE "tenantId"='storage-grant-a' AND "verifiedAt" IS NOT NULL \gset
SELECT "objectKey" AS pending_key,sha256 AS pending_digest FROM public."MailPrivateObject" WHERE "tenantId"='storage-grant-a' AND "verifiedAt" IS NULL \gset
SELECT "objectKey" AS other_key,sha256 AS other_digest FROM public."MailPrivateObject" WHERE "tenantId"='storage-grant-b' \gset
SET SESSION AUTHORIZATION storage_mail_fixture_a;
SELECT 1/(NOT has_table_privilege('public."ZoeStorageMailGrant"','SELECT,INSERT,UPDATE,DELETE'))::integer;
SELECT 1/(NOT has_function_privilege('public.mail_storage_claim(uuid,text)','EXECUTE'))::integer;
SELECT 1/(public.mail_storage_issue('storage-grant-b',:'other_key',:'fixture_namespace','message',:'other_digest',7,'read') IS NULL)::integer;
SELECT 1/(public.mail_storage_issue('storage-grant-a',:'pending_key',:'fixture_namespace','message',:'pending_digest',7,'read') IS NULL)::integer;
SELECT 1/(public.mail_storage_issue('storage-grant-a',:'verified_key',:'fixture_namespace','message',:'verified_digest',8,'read') IS NULL)::integer;
SELECT 1/(public.mail_storage_issue('storage-grant-a',:'verified_key',:'fixture_namespace','media',:'verified_digest',7,'read') IS NULL)::integer;
SELECT 1/(public.mail_storage_issue('storage-grant-a',:'verified_key','wrong','message',:'verified_digest',7,'read') IS NULL)::integer;
SELECT 1/(public.mail_storage_issue('storage-grant-a',:'verified_key',:'fixture_namespace','message',:'pending_digest',7,'read') IS NULL)::integer;
SELECT 1/(public.mail_storage_issue('storage-grant-a',:'verified_key',:'fixture_namespace','message',:'verified_digest',7,'delete') IS NULL)::integer;
SELECT 1/(public.mail_storage_inventory_issue('storage-grant-b',:'fixture_namespace') IS NULL)::integer;
SELECT 1/(public.mail_storage_inventory_issue('storage-grant-a','wrong') IS NULL)::integer;
SELECT 1/(public.mail_storage_inventory_issue('storage-grant-a',repeat('b',32)||'/zoemail-r2-test') IS NULL)::integer;
SELECT public.mail_storage_inventory_issue('storage-grant-a',:'fixture_namespace') AS list_ticket \gset
SELECT public.mail_storage_issue('storage-grant-a',:'pending_key',:'fixture_namespace','message',:'pending_digest',7,'audit') AS audit_ticket \gset
SELECT public.mail_storage_issue('storage-grant-a',:'verified_key',:'fixture_namespace','message',:'verified_digest',7,'read') AS read_ticket \gset
SELECT public.mail_storage_issue('storage-grant-a',:'pending_key',:'fixture_namespace','message',:'pending_digest',7,'put') AS put_ticket \gset
SELECT public.mail_storage_issue('storage-grant-a',:'verified_key',:'fixture_namespace','message',:'verified_digest',7,'read') AS expired_ticket \gset
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION storage_mail_fixture_b;
SELECT 1/(public.mail_storage_issue('storage-grant-a',:'verified_key',:'fixture_namespace','message',:'verified_digest',7,'read') IS NULL)::integer;
RESET SESSION AUTHORIZATION;
UPDATE public."ZoeStorageMailGrant" SET expires=clock_timestamp()-interval '1 second' WHERE "tokenHash"=encode(sha256(convert_to(:'expired_ticket','UTF8')),'hex');
SET SESSION AUTHORIZATION zoestorage_runtime;
SELECT 1/(NOT has_table_privilege('public."MailPrivateObject"','SELECT,INSERT,UPDATE,DELETE'))::integer;
SELECT 1/(NOT has_any_column_privilege('public."MailTenant"','SELECT'))::integer;
SELECT 1/(NOT has_table_privilege('public."ZoeStorageMailGrant"','SELECT,INSERT,UPDATE,DELETE'))::integer;
SELECT 1/(NOT has_function_privilege('public.mail_storage_issue(text,text,text,text,text,integer,text)','EXECUTE'))::integer;
SELECT 1/(NOT has_function_privilege('public.mail_storage_inventory_issue(text,text)','EXECUTE'))::integer;
SELECT 1/(count(*)=0)::integer FROM public.mail_storage_claim(:'audit_ticket','read');
SELECT 1/(count(*)=1 AND bool_and("objectKey"=:'pending_key'))::integer FROM public.mail_storage_claim(:'audit_ticket','audit');
SELECT 1/(count(*)=1 AND bool_and("tenantId"='storage-grant-a' AND "objectKey"='' AND "byteLength"=0))::integer FROM public.mail_storage_claim(:'list_ticket','inventory');
SELECT 1/(count(*)=0)::integer FROM public.mail_storage_claim(:'list_ticket','inventory');
SELECT 1/(NOT public.mail_storage_check(:'read_ticket','read'))::integer;
SELECT 1/(count(*)=0)::integer FROM public.mail_storage_claim(:'read_ticket','put');
SELECT 1/(count(*)=0)::integer FROM public.mail_storage_claim(:'expired_ticket','read');
SELECT 1/(count(*)=1 AND bool_and("tenantId"='storage-grant-a' AND "objectKey"=:'verified_key' AND namespace=:'fixture_namespace' AND kind='message' AND sha256=:'verified_digest' AND "byteLength"=7))::integer FROM public.mail_storage_claim(:'read_ticket','read');
SELECT 1/(count(*)=0)::integer FROM public.mail_storage_claim(:'read_ticket','read');
SELECT 1/(public.mail_storage_check(:'read_ticket','read'))::integer;
SELECT 1/(NOT public.mail_storage_check(:'read_ticket','put'))::integer;
SELECT 1/(count(*)=1 AND bool_and("objectKey"=:'pending_key'))::integer FROM public.mail_storage_claim(:'put_ticket','put');
SELECT 1/(public.mail_storage_check(:'put_ticket','put'))::integer;
SELECT 1/(public.mail_storage_prune()=1)::integer;
RESET SESSION AUTHORIZATION;
UPDATE public."MailTenant" SET enabled=false WHERE id='storage-grant-a';
SET SESSION AUTHORIZATION zoestorage_runtime;
SELECT 1/(NOT public.mail_storage_check(:'read_ticket','read') AND NOT public.mail_storage_check(:'put_ticket','put') AND NOT public.mail_storage_check(:'list_ticket','inventory') AND NOT public.mail_storage_check(:'audit_ticket','audit'))::integer;
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION storage_mail_fixture_a;
SELECT 1/(public.mail_storage_issue('storage-grant-a',:'verified_key',:'fixture_namespace','message',:'verified_digest',7,'read') IS NULL)::integer;
RESET SESSION AUTHORIZATION;
ROLLBACK;
