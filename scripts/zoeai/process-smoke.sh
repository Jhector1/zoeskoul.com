#!/usr/bin/env bash
# Exercise compiled service entry points on an isolated local synthetic restore.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
src=$PWD
app=${1:-$src/apps/zoeai}
test -f "$app/dist/project.mjs"
unset PGHOSTADDR PGSERVICE PGOPTIONS DATABASE_URL PGPASSWORD
root=$(mktemp -d /private/tmp/zoeai-pg.XXXXXXXX)
export PGHOST=$root PGPORT=55468 PGDATABASE=postgres PGUSER=zoeai_test
openssl rand -hex 32 >"$root/pw"
initdb -D "$root/data" -U "$PGUSER" --pwfile="$root/pw" --auth-local=trust --auth-host=scram-sha-256 --no-locale -E UTF8 >"$root/init.log"
pg_ctl -D "$root/data" -l "$root/log" -o "-h 127.0.0.1 -k $root -p $PGPORT -c timezone=UTC" -w start
cleanup(){
  for pid in "${worker:-}" "${gateway:-}"; do
    if [[ -n "$pid" ]]; then kill -TERM "$pid" 2>/dev/null || true; wait "$pid" || true; fi
  done
  pg_ctl -D "$root/data" -m fast -w stop
}
trap cleanup EXIT
test "$(psql -XAt -c 'show data_directory')" = "$root/data"
git show eedcc4b496d3f31a423621554d9be123f716d485:packages/db/prisma/schema.prisma >"$root/baseline.prisma"
(cd packages/db && DATABASE_URL=postgresql://unused@127.0.0.1:1/unused pnpm exec prisma migrate diff --from-empty --to-schema "$root/baseline.prisma" --script) > "$root/schema.sql"
pw=$(openssl rand -hex 24)
printf "CREATE ROLE zoeai_runtime LOGIN PASSWORD '%s';\n" "$pw" |psql -Xq -v ON_ERROR_STOP=1
sh scripts/zoeai/restore.sh
cd "$app"
runtime=(env -i HOME="$HOME" PATH="$PATH" NODE_ENV=production ZOEAI_DATABASE_URL="postgresql://zoeai_runtime:$pw@127.0.0.1:$PGPORT/zoeai_restored" ZOEAI_DATA_KEY="$(openssl rand -hex 32)")
signer=(ZOEAI_BUILD_SECRET="$(openssl rand -hex 32)" ZOEAI_INTERNAL_URL=http://127.0.0.1:55469)
ready(){
  for i in {1..90}; do
    kill -0 "$2" || return 1
    if curl --noproxy '*' -fs "http://127.0.0.1:$1/health/ready"; then echo; return; fi
    sleep 1
  done
  return 1
}
start_worker(){
  "${runtime[@]}" ZOEAI_PORT=55470 ZOEAI_ROLE=worker ZOEAI_LANES=interactive,live-edit node --import tsx src/main.ts &
  worker=$!
  ready 55470 "$worker"
}
probe(){
  "${runtime[@]}" "${signer[@]}" MODE="$1" node --import tsx --input-type=module <"$src/scripts/zoeai/container-probe.mjs"
}
"${runtime[@]}" "${signer[@]}" ZOEAI_PORT=55469 ZOEAI_ROLE=gateway node --import tsx src/main.ts &
gateway=$!
ready 55469 "$gateway"
start_worker
kill -TERM "$worker"; wait "$worker"; worker=
probe submit
start_worker
probe stream
kill -TERM "$worker" "$gateway"
wait "$worker"; worker=
wait "$gateway"; gateway=
echo ZOEAI_PROCESS_SMOKE_PASS
