#!/usr/bin/env bash
# Only first-tenant enrollment. Bootstrap an empty disposable PG17 cluster once.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../../../.."
bin=${ZOEMAIL_PG17_BIN:?set ZOEMAIL_PG17_BIN}
[[ "$bin" = /* && "$("$bin/postgres" --version)" == "postgres (PostgreSQL) 17."* ]]
export PATH="$bin:$PATH"
unset PGHOSTADDR PGOPTIONS PGPASSWORD PGSERVICE PGSERVICEFILE DATABASE_URL ADMIN_DATABASE_URL WEB_DATABASE_URL
export PGPASSFILE=/dev/null
scratch=$(mktemp -d /tmp/zoemail-first.XXXXXXXX)
export PGPORT=55437 PGHOST="$scratch" PGUSER=fixture PGDATABASE=zoe_fresh_mail_test
cleanup_first_tenant(){
 if [[ -f "$scratch/db/postmaster.pid" ]]; then pg_ctl -D "$scratch/db" -w -m fast stop >/dev/null; fi
 [[ "$scratch" == /tmp/zoemail-first.???????? ]] && rm -rf -- "$scratch"
}
trap cleanup_first_tenant EXIT
openssl rand -hex 32 >"$scratch/pw"
initdb -U fixture -D "$scratch/db" -E UTF8 --no-locale --auth-local=trust --auth-host=scram-sha-256 --pwfile="$scratch/pw" >/dev/null
pg_ctl -D "$scratch/db" -l "$scratch/server" -o "-k $scratch -h 127.0.0.1 -p $PGPORT" -w start >/dev/null
cluster=$(psql -XAtw postgres -c 'SELECT system_identifier FROM pg_control_system()')
ZOE_FRESH_POSTGRES_ADMIN_URL="postgresql://fixture:$(cat "$scratch/pw")@127.0.0.1:$PGPORT/postgres" \
 python3 packages/db/scripts/bootstrap-fresh-database.py --new-database "$PGDATABASE" --expected-system-id "$cluster" >"$scratch/bootstrap"
grep -F 'MIGRATION_CHECKSUMS=PASS (204/204)' "$scratch/bootstrap"
psql -Xwq -v ON_ERROR_STOP=1 -f packages/platform-server/scripts/zoemail/roles.sql
export ZOEMAIL_FIRST_SOCKET="$scratch"
python3 -B zoe-infra/hosts/zoebuild/production/deployment/mail_first_test.py
