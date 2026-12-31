#!/usr/bin/env bash
# Invoked as a subshell of rehearse.sh, after checking the fresh cluster.
set -euo pipefail
umask 077
test "$PGHOST:$PGPORT/$PGDATABASE" = 127.0.0.1:58439/zoe_fresh_hosting01
export PGPASSWORD="$owner_password"
test "$(sql -c 'show data_directory')" = "$root/db"
platform=$(sql -c 'SELECT system_identifier FROM pg_control_system()')
export AUTH_PASS=$(openssl rand -hex 32) JOURNAL_PASS=$(openssl rand -hex 32)
sql <<'SQL'
\getenv auth AUTH_PASS
\getenv worker JOURNAL_PASS
CREATE ROLE zoeskoul_app LOGIN NOINHERIT PASSWORD :'auth';
ALTER ROLE zoehosting_worker PASSWORD :'worker';
GRANT USAGE ON SCHEMA public TO zoeskoul_app;
GRANT EXECUTE ON FUNCTION pg_catalog.pg_control_system(),public.hosting_delegate(uuid,text,text,text) TO zoeskoul_app;
GRANT SELECT ON "_prisma_migrations","CodeProject","CodeProjectRevision","BuildProject","BuildRun","BuildResource","BuildSecret" TO zoeskoul_app;
-- Existing FK guard locks both ciphertext rows FOR UPDATE. No changes to secret material.
GRANT UPDATE("updatedAt") ON "BuildSecret" TO zoeskoul_app;
GRANT UPDATE(id) ON "CodeProject","BuildProject" TO zoeskoul_app;
GRANT SELECT ("buildProjectId","completedAt") ON "BuildMediaOriginalPurge" TO zoeskoul_app;
GRANT SELECT ("buildProjectId",state) ON "BuildProductionRecordInsertReceipt" TO zoeskoul_app;
GRANT INSERT ON "BuildResource","BuildSecret" TO zoeskoul_app;
GRANT UPDATE(summary) ON "BuildRun" TO zoeskoul_app;
GRANT UPDATE(status,"updatedAt") ON "BuildResource" TO zoeskoul_app;
SQL
app=$(mktemp -d "$root/app.XXXXXXXX")
mkdir "$app/recovery"
openssl req -x509 -newkey rsa:2048 -nodes -keyout "$app/key" -out "$app/cert" -days 1 -subj /CN=localhost -addext subjectAltName=IP:127.0.0.1 2>"$app/openssl"
openssl rand -hex 32 >"$app/pass"
initdb -D "$app/db" -U synthetic_admin --pwfile="$app/pass" -A scram-sha-256 --no-locale -E UTF8 >"$app/init"
pg_ctl -D "$app/db" -o "-p 58440 -h 127.0.0.1 -k '' -c timezone=UTC -c ssl=on -c ssl_key_file='$app/key' -c ssl_cert_file='$app/cert'" -l "$app/log" -w start
trap 'pg_ctl -D "$app/db" -m fast -w stop' EXIT
admin_sql(){ PGPASSWORD="$(cat "$app/pass")" PGSSLMODE=verify-full PGSSLROOTCERT="$app/cert" sql -p 58440 -U synthetic_admin -d postgres "$@"; }
test "$(admin_sql -c 'show data_directory')" = "$app/db"
application=$(admin_sql -c 'SELECT system_identifier FROM pg_control_system()')
test "$application" != "$platform"
admin_sql -c 'REVOKE CONNECT ON DATABASE postgres FROM PUBLIC; REVOKE CONNECT ON DATABASE template1 FROM PUBLIC'
TMPDIR="$root" python3 -B scripts/zoehosting/transition-rehearsal.py
cd apps/zoehosting
clean=(env -i HOME="$HOME" PATH="$PATH" TMPDIR="$app" LANG=C)
"${clean[@]}" DATABASE_URL="$owner_url" node --import tsx lifecycle-probe.ts seed
vault="$(openssl rand -base64 32)"
probe_authority(){
"${clean[@]}" NODE_ENV=development DATABASE_URL="postgresql://zoeskoul_app:$AUTH_PASS@127.0.0.1:58439/$PGDATABASE" \
 ZOEHOSTING_JOURNAL_PASSWORD="$JOURNAL_PASS" ZOEHOSTING_DELEGATE_SECRET="$(openssl rand -hex 32)" \
 ZOEBUILD_SECRET_MASTER_KEY_B64="$vault" ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET="$(openssl rand -hex 32)" \
 ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID="$platform" ZOEBUILD_APP_DB_SYSTEM_ID="$application" \
 ZOEBUILD_APP_DB_ADMIN_HOST=127.0.0.1 ZOEBUILD_APP_DB_ADMIN_PORT=58440 ZOEBUILD_APP_DB_ADMIN_USER=synthetic_admin \
 ZOEBUILD_APP_DB_ADMIN_PASSWORD="$(cat "$app/pass")" ZOEBUILD_APP_DB_ADMIN_CA_B64="$(openssl base64 -A -in "$app/cert")" \
 ZOEBUILD_APP_DB_RECOVERY_ARCHIVE_KEY="$(openssl rand -hex 32)" ZOEBUILD_APP_DB_COPY_BIN_DIR="$(dirname "$(command -v pg_dump)")" ZOEBUILD_APP_DB_RECOVERY_ARCHIVE_DIR="$app/recovery" \
 node --import tsx lifecycle-probe.ts "$1"
}
probe_authority authority
"${clean[@]}" DATABASE_URL="$owner_url" node --import tsx lifecycle-probe.ts seed-next
# Cold restart with a new signing key, same canonical vault and allocation.
probe_authority restart
