\set ON_ERROR_STOP on
-- Independent provisioning step. Never grant these roles to generated apps.
BEGIN;
DO $roles$
DECLARE n text;
BEGIN
  FOREACH n IN ARRAY ARRAY['zoe_mail_runtime','zoe_mail_outbox'] LOOP
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname=n) THEN
      EXECUTE format('CREATE ROLE %I NOLOGIN', n);
    ELSIF EXISTS (SELECT FROM pg_roles WHERE rolname=n AND
      (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolbypassrls OR rolreplication))
      OR EXISTS (SELECT FROM pg_auth_members WHERE member=n::regrole)
      OR EXISTS (SELECT FROM pg_class c JOIN pg_namespace s ON s.oid=c.relnamespace
        WHERE s.nspname='public' AND c.relkind IN ('r','p','v','m','f')
        AND c.relname NOT IN ('MailTenant','MailProject','MailContact','MailContactLink',
          'MailAudience','MailConsent','MailMembership','MailSuppression','MailEvent','MailBox','MailFolder','MailLetter','MailForm','MailInquiry','MailDelivery','MailDesign','MailSender','MailProjection','MailCampaign','MailAction','MailPrivateObject','MailSentArchive','MailPublication','MailDeliveryArtifact')
        AND (has_any_column_privilege(n,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')
          OR has_table_privilege(n,c.oid,'DELETE,TRUNCATE,TRIGGER')))
      THEN RAISE EXCEPTION 'Unsafe existing role %', n;
    END IF;
  END LOOP;
END $roles$;
GRANT USAGE ON SCHEMA public TO zoe_mail_runtime, zoe_mail_outbox;
REVOKE ALL ON "MailTenant","MailProject","MailContact","MailContactLink","MailAudience",
  "MailConsent","MailMembership","MailSuppression","MailEvent" FROM PUBLIC,zoe_mail_runtime,zoe_mail_outbox;
GRANT SELECT (id,enabled,"runtimeLogin","outboxLogin") ON "MailTenant" TO zoe_mail_runtime, zoe_mail_outbox;
REVOKE EXECUTE ON FUNCTION public.mail_revoke(text,text,uuid) FROM zoe_mail_runtime;
GRANT EXECUTE ON FUNCTION public.mail_context(text,text),public.mail_revoke_browser(text,text,uuid,jsonb),public.mail_enroll_project(text,text,uuid,text) TO zoe_mail_runtime;
GRANT EXECUTE ON FUNCTION public.mail_owner_epoch(text,text,text),public.mail_project_catalog(text,text,uuid) TO zoe_mail_runtime;
GRANT SELECT,INSERT ON "MailContact","MailContactLink","MailAudience","MailConsent",
  "MailMembership","MailSuppression","MailEvent" TO zoe_mail_runtime;
GRANT DELETE ON "MailMembership" TO zoe_mail_runtime;
GRANT SELECT ("tenantId",id,"projectId",operation,purpose,"contactId","audienceId","createdAt")
  ON "MailEvent" TO zoe_mail_outbox;
REVOKE ALL ON "MailBox","MailFolder","MailLetter","MailAction" FROM PUBLIC,zoe_mail_outbox,zoe_mail_runtime;
GRANT EXECUTE ON FUNCTION public.mail_register(text,text,uuid) TO zoe_mail_runtime;
GRANT SELECT,INSERT,UPDATE ON "MailBox" TO zoe_mail_runtime;
GRANT SELECT,INSERT,UPDATE,DELETE ON "MailFolder","MailLetter" TO zoe_mail_runtime;
GRANT SELECT,INSERT ON "MailAction" TO zoe_mail_runtime;
GRANT UPDATE (status) ON "MailAction" TO zoe_mail_runtime;
REVOKE ALL ON "MailForm","MailInquiry","MailDelivery" FROM PUBLIC,zoe_mail_runtime,zoe_mail_outbox;
GRANT SELECT,INSERT,UPDATE ON "MailForm","MailInquiry","MailDelivery" TO zoe_mail_runtime;
GRANT EXECUTE ON FUNCTION public.mail_bound_project(text,text) TO zoe_mail_runtime;
REVOKE ALL ON "MailDesign" FROM PUBLIC,zoe_mail_runtime,zoe_mail_outbox;
GRANT EXECUTE ON FUNCTION public.mail_media(text,text,text), public.mail_media(text,text,text,text[]) TO zoe_mail_runtime;
GRANT SELECT,INSERT ON "MailDesign" TO zoe_mail_runtime;
REVOKE ALL ON "MailSender","MailProjection" FROM PUBLIC,zoe_mail_runtime,zoe_mail_outbox;
GRANT SELECT,INSERT,UPDATE ON "MailSender","MailProjection" TO zoe_mail_runtime;
REVOKE ALL ON "MailCampaign" FROM PUBLIC,zoe_mail_runtime,zoe_mail_outbox;
GRANT SELECT,INSERT,UPDATE ON "MailCampaign" TO zoe_mail_runtime;
REVOKE ALL ON "MailPrivateObject" FROM PUBLIC,zoe_mail_runtime,zoe_mail_outbox;
GRANT SELECT,INSERT ON "MailPrivateObject" TO zoe_mail_runtime;
GRANT UPDATE ("verifiedAt") ON "MailPrivateObject" TO zoe_mail_runtime;
REVOKE ALL ON "MailSentArchive" FROM PUBLIC,zoe_mail_runtime,zoe_mail_outbox;
GRANT SELECT,INSERT ON "MailSentArchive" TO zoe_mail_runtime;
GRANT UPDATE (mime,"mimeObjectKey") ON "MailSentArchive" TO zoe_mail_runtime;
REVOKE ALL ON "MailPublication","MailDeliveryArtifact" FROM PUBLIC,zoe_mail_runtime,zoe_mail_outbox;
GRANT SELECT,INSERT ON "MailPublication","MailDeliveryArtifact" TO zoe_mail_runtime;
GRANT UPDATE (payload,"objectKey") ON "MailDeliveryArtifact" TO zoe_mail_runtime;
-- Compatible with older schemas during a mixed-version rehearsal. Only the
-- tenant runtime group may issue; outbox and public callers cannot.
DO $storage_grants$
BEGIN
 IF to_regprocedure('public.mail_storage_issue(text,text,text,text,text,integer,text)') IS NOT NULL THEN
   GRANT EXECUTE ON FUNCTION public.mail_storage_issue(text,text,text,text,text,integer,text) TO zoe_mail_runtime;
   REVOKE ALL ON FUNCTION public.mail_storage_issue(text,text,text,text,text,integer,text) FROM zoe_mail_outbox;
 END IF;
END $storage_grants$;
DO $inventory_grants$
BEGIN
 IF to_regprocedure('public.mail_storage_inventory_issue(text,text)') IS NOT NULL THEN
   GRANT EXECUTE ON FUNCTION public.mail_storage_inventory_issue(text,text) TO zoe_mail_runtime;
   REVOKE ALL ON FUNCTION public.mail_storage_inventory_issue(text,text) FROM zoe_mail_outbox;
 END IF;
END $inventory_grants$;
COMMIT;
