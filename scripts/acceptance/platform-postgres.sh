#!/usr/bin/env bash
# Disposable loopback cluster only. Never loads product environment files.
set -euo pipefail
cd "$(dirname "$0")/../.."
if [[ ${1:-} != --clean ]]; then
  exec env -i HOME="$HOME" PATH="$PATH" LC_ALL=C bash "$0" --clean
fi
umask 077
lab=$(mktemp -d /tmp/zoe-platform.XXXXXXXX)
export PGHOST=127.0.0.1 PGUSER=postgres PGDATABASE=postgres PGPORT=58462 PGPASSFILE=/dev/null
PGPASSWORD=$(openssl rand -hex 32)
export PGPASSWORD
echo "$PGPASSWORD" >"$lab/password"
initdb -D "$lab/db" -U postgres -A scram-sha-256 --pwfile="$lab/password" --no-locale -E UTF8 >/dev/null
pg_ctl -D "$lab/db" -o "-h 127.0.0.1 -k '' -p $PGPORT -c timezone=UTC" -l "$lab/log" -w start
trap 'pg_ctl -D "$lab/db" -m fast -w stop' EXIT
sql(){ psql -XAtqw -v ON_ERROR_STOP=1 "$@"; }
test "$(sql -c 'show data_directory')" = "$lab/db"
sql -c 'show server_version'
export ZOE_FRESH_POSTGRES_ADMIN_URL="postgresql://postgres:$PGPASSWORD@$PGHOST:$PGPORT/postgres"
python3 packages/db/scripts/bootstrap-fresh-database.py --new-database zoe_fresh_platform01 \
  --expected-system-id "$(sql -c 'select system_identifier from pg_control_system()')"
sql -c 'ALTER DATABASE zoe_fresh_platform01 RENAME TO zoeskoul'
export PGDATABASE=zoeskoul
sql -c 'CREATE ROLE zoeai_runtime NOINHERIT NOLOGIN; CREATE ROLE zoestorage_runtime NOINHERIT NOLOGIN;'
PYTHONPATH=zoe-infra/hosts/zoebuild/production/deployment python3 -B - <<'PY'
from pathlib import Path
import json, os, secrets, subprocess
import platform_schema as schema
import hosting_transition as host
def sql(script, **env):
    return subprocess.check_output(['psql','-XAtqw','-v','ON_ERROR_STOP=1'],input=script,text=True,
                                   env=dict(os.environ,**env)).strip()
def query(script):
    return json.loads(sql(script))
root=Path.cwd()
assert schema.role_state(query(schema.ROLE_SQL))=='prepared'
keys={role:secrets.token_hex(32) for role in schema.ROLES}
sql(schema.grant_transaction(schema.canonical_grants(root),keys))
assert schema.role_state(query(schema.ROLE_SQL))=='active'
for role,pw in keys.items():
    assert sql('select current_user',PGUSER=role,PGPASSWORD=pw)==role
print('RUNTIME_LOGINS=4')
for action,mode,target in [('close','embedded','closed'),('open','closed','private')]:
    before=query(host.SNAPSHOT)
    assert before['mode']==mode and before['schema']==schema.inventory(root)
    cmd=host.transaction(dict(snapshot=before,action=action,target=target,ticket=None))
    sql(cmd)
    sql(cmd)
    if action=='close':
        events=['platform-hosting-closed']
        proofs={}
        def record(event,proof):
            events.append(event)
            proofs[event]=proof
        def guard():
            assert query(host.SNAPSHOT)['mode']=='closed'
        def inventory(script,write):
            return sql(script,PGOPTIONS='-c default_transaction_read_only='+('off' if write else 'on'))
        for _ in range(2):
            schema.adoption(root,schema.a.sha((root/'scripts/zoestorage/inventory.sql').read_bytes()),
                assert_fenced=guard,record=record,events=events,proofs=proofs,psql=inventory)
        assert len(proofs)==2
        print('ADOPTION_CONTROLLER_REPLAY=PASS')
    assert query(host.SNAPSHOT)==dict(before,mode=target,generation=before['generation']+1)
print('HOSTING_GATE_AND_REPLAY=PASS')
PY
sql -v apply=true -f scripts/zoestorage/inventory.sql
printf 'PLATFORM_POSTGRES=PASS\n'
