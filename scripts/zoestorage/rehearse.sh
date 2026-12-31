#!/usr/bin/env bash
# No existing URL or cluster. Keep the stopped synthetic cluster and evidence under .cache.
set -euo pipefail
cd "$(dirname "$0")/../.."
umask 077
mkdir -p .cache
root=$(mktemp -d "$PWD/.cache/rehearse.XXXXXXXX")
export TMPDIR="$root" PGHOST=127.0.0.1 PGPORT=58438 PGUSER=storage_test PGDATABASE=zoe_fresh_baseline1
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
base=a51a11155aa015449f1ac570275622f698d21d52
git archive "$base" packages/db/prisma/migrations packages/db/prisma/schema.prisma packages/db/package.json packages/db/scripts/bootstrap-fresh-database.py | tar -xf - -C "$root"
ln -s "$PWD/packages/db/node_modules" "$root/packages/db/node_modules"
ln -s "$PWD/node_modules" "$root/node_modules"
export ZOE_FRESH_POSTGRES_ADMIN_URL="postgresql://$PGUSER:$PGPASSWORD@$PGHOST:$PGPORT/postgres"
python3 "$root/packages/db/scripts/bootstrap-fresh-database.py" --new-database "$PGDATABASE" --expected-system-id "$(sql -d postgres -c 'select system_identifier from pg_control_system()')" > "$root/baseline.log"
grep 'MIGRATION_CHECKSUMS=PASS' "$root/baseline.log"
# Adapt the old schema-only fixture for the deployed immutable media funding trigger.
sed -e 's/state,funding,"utcDay"/state,funding,"creditReservationId","utcDay"/' \
    -e "s/'completed','credit-metered','2026-10-01'/'dispatching','credit-metered','r2','2026-10-01'/" \
    -e "s/'image','site','owner','synthetic-only\/image'/'asset_historical','site','owner','project-media\/owner\/site\/asset_historical\/'||repeat('d',64)/" \
    -e "s/'image','dispatching'/'asset_historical','dispatching'/" scripts/zoeai/synthetic.sql | sql
sql -f scripts/zoestorage/fixture.sql
snapshot(){
 sql -f scripts/zoeai/history.sql
 sql <<'SQL'
SELECT format('SELECT %L,count(*),coalesce(sum(hashtextextended(to_jsonb(t)::text,0)::numeric),0) FROM public.%I t',tablename,tablename)
FROM pg_tables WHERE schemaname='public' AND tablename ~ '^(Build|Mail|PlatformResource|CodeProject|AiCredit)' ORDER BY tablename
\gexec
SQL
}
snapshot > "$root/before"
pg_dump -Fc -f "$root/baseline.dump"
createdb storage_upgrade
export PGDATABASE=storage_upgrade
pg_restore -e --single-transaction --no-owner -d "$PGDATABASE" "$root/baseline.dump"
snapshot > "$root/restored"
cmp "$root/before" "$root/restored"
sed 's/^COMMIT;/ROLLBACK;/' packages/db/prisma/migrations/20270101000000_zoestorage_v1/migration.sql | sql
test "$(sql -c "SELECT to_regclass('\"ZoeStorageNonce\"') IS NULL")" = t
export DATABASE_URL="postgresql://$PGUSER:$PGPASSWORD@$PGHOST:$PGPORT/$PGDATABASE"
for n in 1 2; do pnpm --filter @zoeskoul/db prisma:deploy > "$root/deploy-$n"; done
pnpm --filter @zoeskoul/db exec prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code
sql -c 'CREATE ROLE zoestorage_runtime LOGIN' -f scripts/zoestorage/grants.sql
sql -f scripts/zoestorage/inventory.sql
sed 's/^COMMIT;/ROLLBACK;/' scripts/zoestorage/inventory.sql | sql -v apply=true > "$root/interrupted"
test "$(sql -c 'SELECT count(*) FROM "ZoeStorageAdoption"')" = 0
sql -v apply=true -f scripts/zoestorage/inventory.sql
test "$(sql -c 'SELECT count(*) FROM "ZoeStorageAdoption"')" = 4
sql -v apply=true -f scripts/zoestorage/inventory.sql
test "$(sql -c 'SELECT count(*) FROM "ZoeStorageAdoption"')" = 4
stop
start
snapshot > "$root/after"
cmp "$root/before" "$root/after"
echo "RESTORE_UPGRADE_ADOPTION_CONSERVATION_PASS $(wc -l < "$root/after") checks"
export STORAGE_FIXTURE_ROOT="$root"
apps/zoestorage/node_modules/.bin/tsx apps/zoestorage/recovery.mts
createdb -T storage_upgrade storage_objects
apps/zoestorage/node_modules/.bin/tsx apps/zoestorage/persistence.mts
createdb -T storage_upgrade storage_retire
# Exercise the production read-only controller query without Docker or host access.
check_dispatches(){
  python3 -B - "$root" "$1" <<'PYTHON'
import subprocess,sys
sys.path.insert(0,'zoe-infra/hosts/zoebuild/production/deployment')
import deploy,storage_release as st
def sql(query):
    return subprocess.check_output(['psql','-XwAtq','-v','ON_ERROR_STOP=1','-d','storage_retire','-c',query])
assert sql('SHOW data_directory').decode().strip()==sys.argv[1]+'/db'
p=dict(cluster=sql('SELECT system_identifier FROM pg_control_system()').decode().strip())
engine=st.Docker(deploy)
engine.run=lambda args:sql(args[-1])
for remote in (True,False):
    try:
        engine.settled(p,remote)
    except RuntimeError as e:
        assert sys.argv[2]=='blocked' and str(e)=='STORAGE_UNSETTLED_OR_WRONG_CLUSTER'
    else:
        assert sys.argv[2]=='clear'
print('STORAGE_CONTROLLER_DISPATCH_'+sys.argv[2].upper()+'_PASS')
PYTHON
}
check_dispatches clear
apps/zoestorage/node_modules/.bin/tsx apps/zoestorage/lifecycle.mts
check_dispatches blocked
sql -d storage_retire -f scripts/zoestorage/recovery.sql > "$root/retirement-review"
# Additional authorization boundary, still within the disposable restored cluster.
sql -f packages/platform-server/scripts/zoemail/roles.sql
sql -f scripts/zoestorage/mail-grants-test.sql
echo STORAGE_MAIL_GRANT_ACCEPTANCE=PASS
apps/zoestorage/node_modules/.bin/tsx apps/zoestorage/mailRecovery.mts
