#!/usr/bin/env bash
# Regenerate the canonical V22 lab with a unique path. Never open an existing lab.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
source packages/db/scripts/postgres-toolchain.sh
zoe_postgres_local_toolchain

echo "ZOEAI_FINANCIAL_POSTGRES_MAJOR=$ZOE_POSTGRES_MAJOR"
postgres --version
for k in PGHOST PGHOSTADDR PGPORT PGSERVICE DATABASE_URL PAYMENT_RUNTIME AUTH_SECRET; do test -z "${!k-}"; done
test -z "$(find apps/payment apps/web packages/db -maxdepth 1 -name '.env*' ! -name '*.example' -print -quit)"
node - <<'JS'
for(const port of [5432,16522])require('node:net').createServer().listen(port,port===5432?'127.0.0.2':'127.0.0.1',function(){this.close()})
JS
lab=$(mktemp -d /private/tmp/zoeai-pay.XXXXXXXX)
d=$(mktemp -d "$PWD/apps/payment/.zoeai-fixture.XXXXXXXX")
cleanup(){
  if [[ -n "${redis_pid:-}" ]]; then kill "$redis_pid" 2>/dev/null || true; wait "$redis_pid" || true; fi
  if [[ -f "$lab/data/postmaster.pid" ]]; then pg_ctl -D "$lab/data" -m fast -w stop; fi
  if [[ $d == "$PWD"/apps/payment/.zoeai-fixture.???????? ]]; then
    for name in setup.sh roles.sh product.sql fixtures.mjs standalone.mjs run.sh; do
      if [[ -f "$d/$name" ]]; then unlink "$d/$name"; fi
    done
    rmdir "$d"
  fi
}
trap cleanup EXIT
for name in setup.sh roles.sh product.sql fixtures.mjs standalone.mjs run.sh; do
  sed -e "s|/private/tmp/zoe22c/lab|$lab|g" -e "s|apps/payment/acceptance/|$d/|g" "apps/payment/acceptance/$name" >"$d/$name"
done
openssl rand -hex 32 >"$lab/pw"
initdb -D "$lab/data" -U labroot --auth=scram-sha-256 --pwfile="$lab/pw" --locale=C -E UTF8 >"$lab/init.log"
echo "host all all 127.0.0.2/32 scram-sha-256" >>"$lab/data/pg_hba.conf"
pg_ctl -D "$lab/data" -o "-c listen_addresses=127.0.0.2 -k $lab -p 5432" -l "$lab/pg.log" -w start
redis-server --bind 127.0.0.1 --port 16522 --save '' --dir "$lab" --pidfile "$lab/redis.pid" --logfile "$lab/redis.log" &
redis_pid=$!
bash "$d/setup.sh"
bash "$d/roles.sh"
bash "$d/run.sh" seed
bash "$d/run.sh" merchant
bash "$d/run.sh" spend
export NODE_OPTIONS="--require=$PWD/apps/payment/scripts/no-network.cjs"
export PAYMENT_DB_SYSTEM_ID="$(cat "$lab/system")" PAYMENT_PLATFORM_GENERATION=2 PAYMENT_DATABASE=zoeskoul PAYMENT_ENVIRONMENT=live PAYMENT_TEST_DATABASE=isolated22
export DATABASE_URL="postgresql://labroot:$(cat "$lab/pw")@127.0.0.2:5432/zoeskoul"
export BILLING_ACCEPTANCE_RUN=V12J5_VERIFIED_DEVELOPMENT_DATABASE BILLING_ACCEPTANCE_CONFIRMED_DATABASE=zoeskoul BILLING_ACCEPTANCE_CONFIRMED_ROLE=labroot
AI_SETTLEMENT_ACCEPTANCE_RUN=V12J8A_VERIFIED_DEVELOPMENT_DATABASE pnpm --filter @zoeskoul/web exec vitest run src/lib/billing/aiCreditSettlementPostgres.acceptance.test.ts
