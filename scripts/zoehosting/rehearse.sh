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
# Only this new isolated database. Exercise the reviewed controller after the receipt probes.
test "$(sql -c "SELECT public.hosting_authority_change(1,'embedded','closed')")" = 2
test "$(sql -c "SELECT public.hosting_authority_change(2,'closed','private')")" = 3
export DATABASE_URL="postgresql://$PGUSER:$PGPASSWORD@$PGHOST:$PGPORT/$PGDATABASE"
(cd apps/zoehosting && node --import tsx probe.ts seed)
export API_PASSWORD=$(openssl rand -hex 24)
export WORKER_PASSWORD=$(openssl rand -hex 24)
(cd apps/zoehosting && node --import tsx worker-probe.ts seed)
sql <<'SQL'
\getenv password API_PASSWORD
ALTER ROLE zoehosting_api LOGIN PASSWORD :'password';
\getenv password WORKER_PASSWORD
ALTER ROLE zoehosting_worker LOGIN PASSWORD :'password';
SQL
export DATABASE_URL="postgresql://zoehosting_api:$API_PASSWORD@$PGHOST:$PGPORT/$PGDATABASE"
export ZOEHOSTING_BUILD_SECRET=$(openssl rand -hex 32)
owner_password="$PGPASSWORD"
worker_url="postgresql://zoehosting_worker:$WORKER_PASSWORD@$PGHOST:$PGPORT/$PGDATABASE"
unset API_PASSWORD WORKER_PASSWORD PGPASSWORD ZOE_FRESH_POSTGRES_ADMIN_URL
(cd apps/zoehosting && node --import tsx probe.ts)

(cd apps/zoehosting && node --import tsx worker-probe.ts api)
bash scripts/zoehosting/benchmark.sh
# Both receipt executions are ordinary restricted logins on the disposable DB.
(cd apps/zoehosting && env -i HOME="$HOME" PATH="$PATH" LANG=C DATABASE_URL="$worker_url" node --import tsx worker-probe.ts worker)
(cd apps/zoehosting && env -i HOME="$HOME" PATH="$PATH" LANG=C DATABASE_URL="$worker_url" node --import tsx worker-probe.ts replay)
PGPASSWORD="$owner_password" sql -c 'GRANT UPDATE (title) ON "CodeProject" TO zoehosting_worker'
(cd apps/zoehosting && env -i HOME="$HOME" PATH="$PATH" LANG=C DATABASE_URL="$worker_url" node --import tsx worker-probe.ts drift)
PGPASSWORD="$owner_password" sql -c 'REVOKE UPDATE (title) ON "CodeProject" FROM zoehosting_worker'
# Recheck the exact original ACL after revoking the injected column grant.
(cd apps/zoehosting && env -i HOME="$HOME" PATH="$PATH" LANG=C DATABASE_URL="$worker_url" node --import tsx worker-probe.ts replay)
# Exercise the canonical binding reader under real dedicated logins. Seed
# only synthetic platform journal rows, not an application database.
owner_url="postgresql://$PGUSER:$owner_password@$PGHOST:$PGPORT/$PGDATABASE"
(cd apps/zoehosting && env -i HOME="$HOME" PATH="$PATH" LANG=C DATABASE_URL="$owner_url" node --import tsx database-binding-probe.ts seed)
(cd apps/zoehosting && env -i HOME="$HOME" PATH="$PATH" LANG=C DATABASE_URL="$DATABASE_URL" node --import tsx database-binding-probe.ts api)
(cd apps/zoehosting && env -i HOME="$HOME" PATH="$PATH" LANG=C DATABASE_URL="$worker_url" node --import tsx database-binding-probe.ts worker)
(source scripts/zoehosting/lifecycle.sh)
unset owner_password owner_url worker_url
printf 'HOSTING_RESTRICTED_JOURNAL_REHEARSAL=PASS\n'
