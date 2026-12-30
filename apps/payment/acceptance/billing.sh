#!/usr/bin/env bash
# Reopen ONLY the V20E22C isolated lab in place. Never provision or republish.
set -euo pipefail
umask 077
lab=/private/tmp/zoe22c/lab
d=apps/payment/acceptance
test -f "$lab/fixture.json" && test -f "$lab/system" && test -f "$lab/zoeskoul_payment"
test "$(realpath "$lab/data")" = "$lab/data"
test "$(cat "$lab/data/PG_VERSION")" = 17
test ! -f "$lab/data/postmaster.pid"
test -z "$(find apps/payment apps/web packages/db -maxdepth 1 -name '.env*' ! -name '*.example' -print -quit)"
for name in PGHOST PGHOSTADDR PGSERVICE PGPORT DATABASE_URL REDIS_URL AUTH_SECRET PAYMENT_RUNTIME LEARNOIR_STRIPE_SECRET_KEY UPSTASH_REDIS_REST_URL UPSTASH_REDIS_REST_TOKEN; do
  test -z "${!name-}"
done
node - <<'JS'
const net=require("node:net");
for(const port of [5432,16522,19721,19722,19723,19724,19725,19726])
 net.createServer().listen(port,port===5432?"127.0.0.2":"127.0.0.1",function(){this.close()});
JS
pg_ctl -D "$lab/data" -o "-c listen_addresses=127.0.0.2 -k $lab -p 5432" -l "$lab/pg.log" -w start
stop() {
  if [[ -f $lab/redis.pid ]] && [[ $(redis-cli -h 127.0.0.1 -p 16522 info server | tr -d '\r' | sed -n 's/^process_id://p') == "$(cat "$lab/redis.pid")" ]]; then
    redis-cli -h 127.0.0.1 -p 16522 shutdown nosave
  fi
  pg_ctl -D "$lab/data" -m fast -w stop
}
trap stop EXIT
redis-server --bind 127.0.0.1 --port 16522 --save '' --dir "$lab" --daemonize yes --pidfile "$lab/redis.pid" --logfile "$lab/redis.log"
sleep 1
query() {
  PGPASSWORD=$(cat "$lab/pw") psql -XAt -v ON_ERROR_STOP=1 -U labroot -h 127.0.0.2 -p 5432 -d zoeskoul -c "$1"
}
test "$(query 'show data_directory')" = "$lab/data"
test "$(query 'select system_identifier from pg_control_system()')" = "$(cat "$lab/system")"
# C used Prisma db push, which omitted the default builder_ai seed. Load only
# the original fixture values into an empty lab policy, never DDL or a catalog.
if [[ $(query "SELECT count(*) FROM \"PlatformCapabilityPolicyHead\" WHERE product='builder_ai'") == 0 ]]; then
  test "$(query "SELECT count(*) FROM \"PlatformCapabilityPolicyRevision\" WHERE product='builder_ai'")" = 0
  seed=packages/db/prisma/migrations/20261201130000_platform_capability_policy/migration.sql
  query "BEGIN; $(sed -n '/^INSERT INTO "PlatformCapabilityPolicyRevision"/,$p' "$seed") COMMIT;"
fi
snapshot() {
  for name in PlatformBuilderCatalogRevision PlatformBuilderCatalogPriceBinding PlatformCapabilityPolicyHead PlatformCapabilityPolicyRevision Subscription AiCreditWallet AiCreditLedgerEntry StripeEvent PaymentAuthority; do
    query "SELECT to_jsonb(r)::text FROM public.\"$name\" r ORDER BY 1" | shasum -a 256
  done
}
before=$(snapshot)
if [[ $# == 0 ]]; then set -- missing disconnected unauthorized timeout connected; fi
for scenario in "$@";do
  echo "SCENARIO=$scenario"
  V22D_CASE=$scenario bash "$d/run.sh" billing
done
test "$before" = "$(snapshot)"
echo "CATALOG_POLICY_SUBSCRIPTIONS_BALANCES_EVENTS_AUTHORITY_UNCHANGED"
