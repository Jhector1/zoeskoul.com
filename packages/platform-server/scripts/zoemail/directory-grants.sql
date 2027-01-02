\set ON_ERROR_STOP on
-- Supply existing private Web and Build logins as psql identifiers.
-- Directory and activation logins must be separately provisioned with SCRAM.
BEGIN;
DO $$ DECLARE n text;
BEGIN
 FOREACH n IN ARRAY ARRAY['zoemail_activation','zoemail_directory'] LOOP
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname=n AND rolcanlogin AND NOT
      (rolsuper OR rolcreatedb OR rolcreaterole OR rolbypassrls OR rolreplication))
    OR EXISTS(SELECT FROM pg_auth_members WHERE member=n::regrole)
    OR has_any_column_privilege(n,'public."MailBox"','SELECT,INSERT,UPDATE')
    OR has_any_column_privilege(n,'public."PlatformResourceGrant"','SELECT,INSERT,UPDATE')
    THEN RAISE EXCEPTION 'Unsafe Mail control role'; END IF;
 END LOOP;
END $$;
GRANT USAGE ON SCHEMA public TO zoemail_activation,zoemail_directory;
GRANT EXECUTE ON FUNCTION pg_catalog.pg_control_system() TO zoemail_activation,zoemail_directory,zoe_mail_runtime;
GRANT EXECUTE ON FUNCTION public.mail_request_workspace(text,uuid,text,text) TO zoemail_directory,:"web_login";
GRANT EXECUTE ON FUNCTION public.mail_directory_active(text,uuid),public.mail_directory_logout(text,uuid,jsonb) TO zoemail_directory;
GRANT EXECUTE ON FUNCTION public.mail_project_route(text) TO :"build_login";
GRANT EXECUTE ON FUNCTION public.mail_claim_activation(),public.mail_finish_activation(text,uuid,text,boolean) TO zoemail_activation;
GRANT EXECUTE ON FUNCTION public.mail_defer_activation(text,uuid),public.mail_retry_activation(text),public.mail_active_runtime(text) TO zoemail_activation;
COMMIT;
