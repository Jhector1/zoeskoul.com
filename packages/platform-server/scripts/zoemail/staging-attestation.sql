\set ON_ERROR_STOP on
-- After roles.sql, on the reviewed staging database only. The runtime needs
-- the same actual cluster attestation as Accounts, not administrative roles.
BEGIN;
GRANT EXECUTE ON FUNCTION pg_catalog.pg_control_system() TO zoe_mail_runtime;
COMMIT;
