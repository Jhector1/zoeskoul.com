\set ON_ERROR_STOP on
-- Operator connection to postgres. Schema and API grants are installed separately.
SELECT current_database()='postgres' AND current_setting('server_version_num')::int/10000=17
 AND (SELECT system_identifier::text FROM pg_control_system())=:'cluster'
 AND :'name' ~ '^listmonk_[0-9a-f]{32}$' AND NOT pg_is_in_recovery() AS valid \gset
\if :valid
\else
 SELECT 1/0;
\endif
SELECT pg_advisory_lock(hashtextextended(:'name',0));
SELECT format('CREATE ROLE %I LOGIN PASSWORD NULL NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 4',:'name')
 WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname=:'name') \gexec
SELECT EXISTS(SELECT FROM pg_roles r WHERE rolname=:'name' AND rolcanlogin AND rolconnlimit=4
 AND NOT (rolsuper OR rolinherit OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
 AND NOT EXISTS(SELECT FROM pg_auth_members WHERE member=r.oid OR (roleid=r.oid AND member<>current_user::regrole))) AS safe \gset
\if :safe
\else
 SELECT 1/0;
\endif
SELECT format('CREATE DATABASE %I OWNER %I',:'name',:'name') WHERE NOT EXISTS
 (SELECT FROM pg_database WHERE datname=:'name') \gexec
SELECT datdba=(:'name')::regrole AS owned FROM pg_database WHERE datname=:'name' \gset
\if :owned
 REVOKE ALL ON DATABASE :"name" FROM PUBLIC;
\else
 SELECT 1/0;
\endif
