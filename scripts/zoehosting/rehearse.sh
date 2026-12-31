#!/usr/bin/env bash
# No existing URL or cluster. Keep the stopped synthetic cluster and evidence under .cache.
set -euo pipefail
cd "$(dirname "$0")/../.."
umask 077
mkdir -p .cache
root=$(mktemp -d "$PWD/.cache/rehearse.XXXXXXXX")
export TMPDIR="$root" PGHOST=127.0.0.1 PGPORT=58439 PGUSER=hosting_test PGDATABASE=zoe_fresh_hosting01
unset PGHOSTADDR PGSERVICE PGOPTIONS PGDATABASE_URL DATABASE_URL PGSSLMODE
export PGPASSWORD=$(openssl rand -hex 24)
echo "$PGPASSWORD" > "$root/password"
initdb -D "$root/db" -U "$PGUSER" --pwfile="$root/password" -A scram-sha-256 --no-locale -E UTF8 > "$root/init"
start(){ pg_ctl -D "$root/db" -o "-p $PGPORT -h 127.0.0.1 -k '' -c timezone=UTC" -l "$root/log" -w start; }
stop(){ pg_ctl -D "$root/db" -m fast -w stop; }
start
trap stop EXIT
sql(){ psql -XAtq -v ON_ERROR_STOP=1 "$@"; }
test "$(sql -d postgres -c 'show data_directory')" = "$root/db"
export ZOE_FRESH_POSTGRES_ADMIN_URL="postgresql://$PGUSER:$PGPASSWORD@$PGHOST:$PGPORT/postgres"
python3 packages/db/scripts/bootstrap-fresh-database.py --new-database "$PGDATABASE" --expected-system-id "$(sql -d postgres -c 'select system_identifier from pg_control_system()')"
sql -f scripts/zoehosting/grants.sql
export API_PASSWORD=$(openssl rand -hex 24)
sql <<'SQL'
\getenv password API_PASSWORD
ALTER ROLE zoehosting_api LOGIN PASSWORD :'password';
SQL
export DATABASE_URL="postgresql://zoehosting_api:$API_PASSWORD@$PGHOST:$PGPORT/$PGDATABASE"
export ZOEHOSTING_BUILD_SECRET=$(openssl rand -hex 32)
export NODE_ENV=production ZOEHOSTING_PROCESS=api ZOEBUILD_HOSTED_FENCED_PRODUCTION=1 ZOEBUILD_HOSTED_PRODUCTION_HTTPS_READY=1
export ZOEBUILD_HOSTED_PRODUCTION_PUBLIC_ORIGIN=https://example.site ZOEBUILD_HOSTED_PRODUCTION_CONTROL_ORIGIN=https://build.example.com
unset API_PASSWORD PGPASSWORD ZOE_FRESH_POSTGRES_ADMIN_URL
(cd apps/zoehosting && env -i HOME="$HOME" PATH="$PATH" DATABASE_URL="$DATABASE_URL" ZOEHOSTING_BUILD_SECRET="$ZOEHOSTING_BUILD_SECRET" NODE_ENV=production ZOEHOSTING_PROCESS=api ZOEBUILD_HOSTED_FENCED_PRODUCTION=1 ZOEBUILD_HOSTED_PRODUCTION_HTTPS_READY=1 ZOEBUILD_HOSTED_PRODUCTION_PUBLIC_ORIGIN=https://example.site ZOEBUILD_HOSTED_PRODUCTION_CONTROL_ORIGIN=https://build.example.com node --import tsx probe.ts)
