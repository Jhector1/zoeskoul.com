#!/usr/bin/env bash
set -eu
umask 077
pgbin=${ZOEMAIL_PG17_BIN:-$(dirname "$(command -v postgres)")}
[[ "$pgbin" == /* && -x "$pgbin/initdb" && -x "$pgbin/pg_ctl" && "$("$pgbin/postgres" --version)" == "postgres (PostgreSQL) 17."* ]] || { echo 'PG17=BLOCKED'; exit 2; }
export PATH="$pgbin:$PATH"
bin="${LISTMONK_BIN:?path to the verified Listmonk 6.2.0 binary}"
root=$(cd "$(dirname "$0")/../../../.." && pwd)
scratch=$(mktemp -d /tmp/zoemail-list.XXXXXXXX)
unset PGHOSTADDR PGSERVICE PGOPTIONS PGDATABASE PGPASSWORD
export PGHOST="$scratch" PGPORT=55441 PGUSER=fixture
pids=""
cleanup(){
 for pid in $pids;do kill "$pid" 2>/dev/null||true;done
 wait || true
 if [[ -f "$scratch/db/postmaster.pid" ]];then pg_ctl -D "$scratch/db" -m fast -w stop >/dev/null;fi
 [[ "$scratch" == /tmp/zoemail-list.???????? ]] && rm -rf -- "$scratch"
}
trap cleanup EXIT
cd "$scratch"
openssl rand -hex 32 >pw
initdb -U fixture -D db -E UTF8 --no-locale --auth-host=scram-sha-256 --auth-local=trust --pwfile=pw >/dev/null
pg_ctl -D db -l pg.log -o "-k $scratch -h 127.0.0.1 -p $PGPORT" -w start
base="$root/packages/platform-server/scripts/zoemail"
cluster=$(psql -XAt postgres -c "SELECT system_identifier FROM pg_control_system()")
for n in 1 2;do
 business=tenant-a
 if [[ $n == 2 ]]; then business=tenant-b;fi
 name="listmonk_$(printf %s "$business" | openssl dgst -sha256 -r | cut -c1-32)"
 if [[ $n == 1 ]]; then first="$name"; fi
 password=$(openssl rand -hex 24)
 for i in 1 2;do
   psql -Xq postgres -v name="$name" -v cluster="$cluster" -f "$base/listmonk-db.sql"
 done
 psql -Xq -v ON_ERROR_STOP=1 postgres <<SQL
ALTER ROLE $name PASSWORD '$password';
SQL
 port=$((15540+n))
 cat >"$name.toml" <<TOML
[app]
address="127.0.0.1:$port"
[db]
host="127.0.0.1"
port=$PGPORT
database="$name"
user="$name"
password="$password"
ssl_mode="disable"
max_open=3
max_idle=1
max_lifetime="60s"
TOML
 export LISTMONK_ADMIN_USER=operator LISTMONK_ADMIN_PASSWORD="$(openssl rand -hex 24)"
 for i in 1 2; do "$bin" --config "$name.toml" --install --idempotent --yes >"$name.install" 2>&1; done
 for i in 1 2; do psql -Xq -v ON_ERROR_STOP=1 "$name" -f "$root/packages/platform-server/scripts/zoemail/listmonk-role.sql"; done
 role_id=$(psql -XAt "$name" -c "SELECT id FROM roles WHERE name='ZoeMail projection'")
 "$bin" --config "$name.toml" --passive >"$name.log" 2>&1 &
 pid=$!
 pids="$pids $pid"
 for i in {1..25};do
   kill -0 "$pid"
   if curl -sS --noproxy "*" -o /dev/null "http://127.0.0.1:$port/api/health" 2>/dev/null;then break;fi
   sleep 0.3
 done
 kill -0 "$pid"
 curl -sS --noproxy "*" -o /dev/null "http://127.0.0.1:$port/api/health"
 echo "instance=$n rssKiB=$(ps -p "$pid" -o rss=) dbBytes=$(psql -XAt "$name" -c 'SELECT pg_database_size(current_database())')"
 curl --noproxy '*' -sS http://127.0.0.1:$port/api/health |head -c 150
 echo "unauthenticated API $(curl --noproxy "*" -s -o /dev/null -w '%{http_code}' http://127.0.0.1:$port/api/lists)"
 echo "operator API $(curl --noproxy "*" -s -o /dev/null -w '%{http_code}' -K - http://127.0.0.1:$port/api/lists <<<"user=operator:$LISTMONK_ADMIN_PASSWORD")"
 for i in 1 2;do python3 "$base/listmonk-provision.py" "$port" "$role_id" "$business";done
done
test "$(psql -XAt postgres -c "SELECT has_database_privilege('$first','$name','CONNECT') OR has_database_privilege('$name','$first','CONNECT')")" = f
echo LISTMONK_DATABASE_ISOLATION=PASS
if [[ "${ZOEMAIL_WITH_STACK:-}" == 1 ]];then
 (unset LISTMONK_ADMIN_PASSWORD LISTMONK_ADMIN_USER; cd "$root"
 ZOEMAIL_PASSIVE_FIXTURE="$scratch/fixture15541" bash packages/platform-server/scripts/zoemail/test-postgres.sh)
fi
