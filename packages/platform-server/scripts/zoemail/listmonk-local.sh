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
for n in 1 2;do
 name="mailtest$n"
 password=$(openssl rand -hex 24)
 psql -Xq -v ON_ERROR_STOP=1 postgres <<SQL
CREATE ROLE $name LOGIN PASSWORD '$password';
CREATE DATABASE $name OWNER $name;
REVOKE CONNECT ON DATABASE $name FROM PUBLIC;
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
# Test-only bootstrap. Never provision an administrator-level API user for a customer.
python3 - "$port" "$role_id" <<'PY'
from http.cookiejar import CookieJar
import json,sys,os,base64,urllib.request as http,urllib.parse as url
base='http://127.0.0.1:'+sys.argv[1]
jar=CookieJar()
client=http.build_opener(http.ProxyHandler({}),http.HTTPCookieProcessor(jar))
login=client.open(base+"/admin/login")
login.read()
assert any(x.name=="nonce" for x in jar)
fields=dict(username="operator",password=os.environ["LISTMONK_ADMIN_PASSWORD"],next="/admin/",nonce=next((x.value for x in jar if x.name=='nonce'),''))
session=client.open(base+"/admin/login",url.urlencode(fields).encode())
def api(path,payload=None):
 req=http.Request(base+"/api/"+path,None if payload is None else json.dumps(payload).encode(),{"Content-Type":"application/json","Origin":base,"Referer":base+"/admin/"})
 try:return json.load(client.open(req))['data']
 except http.HTTPError as e:
  print('Fixture API rejected',path,e.code);raise
assert any(x.name=="session" for x in jar)
acct=api("users",dict(username="zoemail",type="api",name="ZoeMail test",status="enabled",user_role_id=int(sys.argv[2])))
assert acct["password"]
client=http.build_opener(http.ProxyHandler({}))
client.addheaders=[('Authorization','Basic '+base64.b64encode(('zoemail:'+acct['password']).encode()).decode())]
assert api("lists") is not None
try:client.open(base+"/api/users")
except http.HTTPError as e:assert e.code in (401,403)
else:raise RuntimeError("Projection user may administer accounts")
if sys.argv[1]=="15542":
 try:client.open('http://127.0.0.1:15541/api/lists')
 except http.HTTPError as e:assert e.code in (401,403)
 else:raise RuntimeError("Cross-instance API accepted")
 print("LISTMONK_API_ISOLATION=PASS")
with open('fixture'+sys.argv[1],'w') as f:json.dump(dict(tenant="tenant-a" if sys.argv[1]=="15541" else "tenant-b",database="mailtest"+sys.argv[1][-1],token=acct["password"],user="zoemail",url=base,passive=True),f)
PY
done
test "$(psql -XAt postgres -c "SELECT has_database_privilege('mailtest1','mailtest2','CONNECT') OR has_database_privilege('mailtest2','mailtest1','CONNECT')")" = f
echo LISTMONK_DATABASE_ISOLATION=PASS
if [[ "${ZOEMAIL_WITH_STACK:-}" == 1 ]];then
 (unset LISTMONK_ADMIN_PASSWORD LISTMONK_ADMIN_USER; cd "$root"
 ZOEMAIL_PASSIVE_FIXTURE="$scratch/fixture15541" bash packages/platform-server/scripts/zoemail/test-postgres.sh)
fi
