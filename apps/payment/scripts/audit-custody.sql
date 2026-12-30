-- Read-only, after supplemental DDL and the existing audit-roles.sql.
BEGIN READ ONLY;
DO $check$
DECLARE role_row record; object_name text;
BEGIN
 IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public."BuildSecret"'::regclass)
 OR NOT EXISTS(SELECT FROM pg_policy WHERE polrelid='public."BuildSecret"'::regclass AND polname='project_secrets')
 OR NOT EXISTS(SELECT FROM pg_trigger WHERE tgrelid='public."CommerceProviderConnection"'::regclass
    AND tgname='payment_store_connection' AND tgenabled IN ('O','A') AND tgfoid='public.payment_store_write()'::regprocedure)
 THEN RAISE EXCEPTION 'STORE_PROTECTION_MISSING'; END IF;
 FOREACH object_name IN ARRAY ARRAY['payment_store_vault','payment_consent','payment_subscriber','payment_recurring','payment_recurring_period'] LOOP
  IF NOT EXISTS(SELECT FROM pg_trigger WHERE tgrelid=('public.'||object_name)::regclass
     AND tgname='payment_writer' AND tgenabled IN ('O','A') AND tgfoid='public.payment_writer_guard()'::regprocedure)
     OR NOT has_table_privilege('zoeskoul_payment','public.'||object_name,'SELECT')
     OR NOT has_table_privilege('zoeskoul_payment','public.'||object_name,'INSERT')
  THEN RAISE EXCEPTION 'PAYMENT_CUSTODY_INCOMPLETE'; END IF;
  FOR role_row IN SELECT oid,rolname FROM pg_roles WHERE rolcanlogin AND NOT rolsuper LOOP
   IF role_row.rolname <> 'zoeskoul_payment' AND
     (has_any_column_privilege(role_row.oid,'public.'||object_name,'SELECT,INSERT,UPDATE')
      OR has_table_privilege(role_row.oid,'public.'||object_name,'DELETE,TRUNCATE,TRIGGER'))
   THEN RAISE EXCEPTION 'Unexpected custody privilege on % for %',object_name,role_row.rolname; END IF;
  END LOOP;
 END LOOP;
 IF has_table_privilege('zoeskoul_payment','public.payment_store_vault','DELETE,TRUNCATE,TRIGGER')
 OR has_any_column_privilege('zoeskoul_payment','public.payment_store_vault','UPDATE')
 OR has_any_column_privilege('zoeskoul_payment','public."BuildSecret"','SELECT,UPDATE,INSERT')
 OR has_function_privilege('zoeskoul_app','public.payment_store_secret(text,text)','EXECUTE')
 THEN RAISE EXCEPTION 'UNSAFE_STORE_CUSTODY'; END IF;
END $check$;
COMMIT;
