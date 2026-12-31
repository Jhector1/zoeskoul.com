\set ON_ERROR_STOP on
-- Run as a role auditor after provisioning. Include inherited and PUBLIC privileges.
BEGIN READ ONLY;
DO $audit$
DECLARE r record; operative text; memberships int; t text;
BEGIN
 FOR r IN SELECT * FROM pg_roles WHERE rolname LIKE 'zoe\_payment\_%'
   OR pg_has_role(oid,'zoe_payment_product','member') OR pg_has_role(oid,'zoe_payment_runtime','member')
   OR pg_has_role(oid,'zoe_payment_operator','member') OR pg_has_role(oid,'zoe_payment_import','member')
 LOOP
   -- pg_has_role() returns true for all roles for a superuser. Check actual memberships separately.
   IF r.rolsuper AND NOT EXISTS(SELECT FROM pg_auth_members a WHERE a.member=r.oid AND
      a.roleid IN ('zoe_payment_product'::regrole,'zoe_payment_runtime'::regrole,
                   'zoe_payment_operator'::regrole,'zoe_payment_import'::regrole)) THEN CONTINUE; END IF;
   SELECT count(*),min(n) INTO memberships,operative
     FROM unnest(ARRAY['zoe_payment_product','zoe_payment_runtime','zoe_payment_operator','zoe_payment_import']) n
     WHERE pg_has_role(r.oid,n,'member');
   IF memberships<>1 OR r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolbypassrls OR r.rolreplication
      OR has_schema_privilege(r.oid,'public','CREATE')
      OR has_table_privilege(r.oid,'public."PaymentAuthority"','INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER')
      OR has_any_column_privilege(r.oid,'public."PaymentAuthority"','INSERT,UPDATE')
      OR has_table_privilege(r.oid,'public."PaymentAdmission"','INSERT,UPDATE,DELETE,TRUNCATE')
      OR has_table_privilege(r.oid,'public."PaymentAuthorityAudit"','INSERT,UPDATE,DELETE,TRUNCATE')
      OR (operative='zoe_payment_operator') IS DISTINCT FROM has_function_privilege(r.oid,
           'public.payment_transition(text,integer,text,text)','EXECUTE')
      OR (operative='zoe_payment_operator') IS DISTINCT FROM has_function_privilege(r.oid,
           'public.payment_abandon(uuid,text)','EXECUTE')
      OR (operative IN ('zoe_payment_runtime','zoe_payment_import')) IS DISTINCT FROM
          has_any_column_privilege(r.oid,'public."PaymentCredential"','SELECT')
      OR (operative NOT IN ('zoe_payment_runtime','zoe_payment_import') AND
          has_table_privilege(r.oid,'public."PaymentCredential"','INSERT,UPDATE,DELETE,TRUNCATE'))
      OR EXISTS(SELECT FROM pg_class WHERE relnamespace='public'::regnamespace AND
          relname IN ('PaymentAuthority','PaymentAdmission','PaymentAuthorityAudit','PaymentCredential','PaymentArchive')
          AND pg_has_role(r.oid,relowner,'member'))
      OR EXISTS(SELECT FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname LIKE 'payment\_%'
          AND pg_has_role(r.oid,proowner,'member'))
   THEN RAISE EXCEPTION 'Unsafe Payment privileges for %',r.rolname; END IF;
   IF to_regclass('public."PaymentReleaseFence"') IS NOT NULL THEN
     IF has_table_privilege(r.oid,'public."PaymentReleaseFence"','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES')
       OR has_any_column_privilege(r.oid,'public."PaymentReleaseFence"','SELECT,INSERT,UPDATE,REFERENCES')
       OR (operative='zoe_payment_operator') IS DISTINCT FROM has_function_privilege(r.oid,'public.payment_release_fence_begin(text,integer,integer)','EXECUTE')
       OR (operative='zoe_payment_operator') IS DISTINCT FROM has_function_privilege(r.oid,'public.payment_release_fence_status(text)','EXECUTE')
       OR (operative='zoe_payment_operator') IS DISTINCT FROM has_function_privilege(r.oid,'public.payment_release_fence_finish(text)','EXECUTE')
       OR has_function_privilege(r.oid,'public.payment_release_lock()','EXECUTE')
       OR has_function_privilege(r.oid,'public.payment_release_authority(integer,integer)','EXECUTE')
       OR has_function_privilege(r.oid,'public.payment_release_operator(text)','EXECUTE')
       OR has_function_privilege(r.oid,'public.payment_release_guard()','EXECUTE')
     THEN RAISE EXCEPTION 'Unsafe Payment release fence privileges for %',r.rolname; END IF;
   END IF;
   IF operative='zoe_payment_runtime' THEN
     -- Session authority dependencies are read-only; storage metering needs only two columns.
     FOREACH t IN ARRAY ARRAY['ZoeBuildSupportSession','UserOnboardingProfile','UserOnboardingDepartment'] LOOP
       IF NOT has_table_privilege(r.oid,format('public.%I',t),'SELECT') OR
          has_table_privilege(r.oid,format('public.%I',t),'INSERT,UPDATE,DELETE,TRUNCATE') OR
          has_any_column_privilege(r.oid,format('public.%I',t),'INSERT,UPDATE')
       THEN RAISE EXCEPTION 'Unsafe Payment session reader % on %',r.rolname,t; END IF;
     END LOOP;
     IF NOT has_column_privilege(r.oid,'public."BuildManagedBinaryUploadIntent"','ownerId','SELECT') OR
        NOT has_column_privilege(r.oid,'public."BuildManagedBinaryUploadIntent"','byteLength','SELECT') OR
        has_table_privilege(r.oid,'public."BuildManagedBinaryUploadIntent"','SELECT,INSERT,UPDATE,DELETE,TRUNCATE') OR
        has_any_column_privilege(r.oid,'public."BuildManagedBinaryUploadIntent"','INSERT,UPDATE') OR
        EXISTS(SELECT FROM pg_attribute a WHERE a.attrelid='public."BuildManagedBinaryUploadIntent"'::regclass
          AND a.attnum>0 AND NOT a.attisdropped AND a.attname NOT IN ('ownerId','byteLength')
          AND has_column_privilege(r.oid,a.attrelid,a.attnum,'SELECT'))
     THEN RAISE EXCEPTION 'Unsafe Payment storage meter %',r.rolname; END IF;
     IF NOT has_column_privilege(r.oid,'public."User"','updatedAt','UPDATE')
     THEN RAISE EXCEPTION 'Missing Payment User timestamp permission for %',r.rolname; END IF;
   END IF;
   IF operative='zoe_payment_product' THEN
     FOREACH t IN ARRAY ARRAY['Subscription','StripeEvent','PlatformBillingIdentity','MerchantPayment','MerchantRefund','PaymentConnection','PaymentArchive'] LOOP
       IF has_table_privilege(r.oid,format('public.%I',t),'INSERT,UPDATE,DELETE,TRUNCATE') OR
          has_any_column_privilege(r.oid,format('public.%I',t),'INSERT,UPDATE')
       THEN RAISE EXCEPTION 'Unexpected product writer % on %',r.rolname,t; END IF;
     END LOOP;
   END IF;
 END LOOP;
END $audit$;
COMMIT;
