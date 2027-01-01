#!/usr/bin/env bash
set -euo pipefail
umask 077
lab=/private/tmp/zoe22c/lab
export NODE_OPTIONS="--require=$PWD/apps/payment/scripts/no-network.cjs"
export PAYMENT_DB_SYSTEM_ID=$(cat "$lab/system") PAYMENT_PLATFORM_GENERATION=2 PAYMENT_MERCHANT_GENERATION=2 PAYMENT_DATABASE=zoeskoul PAYMENT_ENVIRONMENT=live PAYMENT_TEST_DATABASE=isolated22
export ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID=$PAYMENT_DB_SYSTEM_ID
export ZOESKOUL_ACCOUNTS_CENTRAL_PROD=true ZOESKOUL_ACCOUNTS_ORIGIN=https://accounts.zoeskoul.com ZOESKOUL_ACCOUNTS_WEBSITE_ORIGIN=https://zoeskoul.com
export NEXT_PUBLIC_WEBSITE_ORIGIN=https://zoeskoul.com NEXT_PUBLIC_ZOEBUILD_ORIGIN=https://build.zoeskoul.com
export APP_ORIGIN="$NEXT_PUBLIC_WEBSITE_ORIGIN"
test "$(PGPASSWORD=$(cat "$lab/pw") psql -XAt -U labroot -h 127.0.0.2 -p 5432 -d zoeskoul -c 'show data_directory')" = "$lab/data"
test "$(redis-cli -h 127.0.0.1 -p 16522 info server | tr -d '\r' | sed -n 's/^process_id://p')" = "$(cat "$lab/redis.pid")"
export PAYMENT_KEY_WEB=$(openssl rand -hex 32)
if [ "$1" = seed ]; then
  DATABASE_URL="postgresql://labroot:$(cat "$lab/pw")@127.0.0.2:5432/zoeskoul" node apps/payment/acceptance/fixtures.mjs > "$lab/fixture.json"
  exit
fi
export V22_FIXTURE=$(cat "$lab/fixture.json")
if [ "$1" = subscription ] || [ "$1" = merchant ]; then
 V22_EXTERNAL=$(DATABASE_URL="postgresql://labroot:$(cat "$lab/pw")@127.0.0.2:5432/zoeskoul" node apps/payment/acceptance/standalone.mjs)
 export V22_EXTERNAL
fi
if [ "$1" = spend ]; then
 DATABASE_URL="postgresql://zoeskoul_app:$(cat "$lab/zoeskoul_app")@127.0.0.2:5432/zoeskoul" pnpm --filter @zoeskoul/zoebuild exec vitest run src/lib/build/productionAiBillingRegistry.test.ts src/lib/build/zoeProductionBillingGate.test.ts
 exit
fi
if [ "$1" = billing ]; then
  case "${V22D_CASE:?}" in missing|disconnected|connected|unauthorized|timeout) ;; *) exit 64 ;; esac
  bash apps/payment/acceptance/private.sh billing
  exit
fi
if [ "$1" = navigation ]; then bash apps/payment/acceptance/private.sh navigation; exit; fi
if [ "$1" = private ]; then bash apps/payment/acceptance/private.sh; exit; fi
if [ "$1" = vault ]; then
 export ZOEBUILD_SECRET_MASTER_KEY_B64=$(openssl rand -base64 32) PAYMENT_VAULT_ACTIVE=lab PAYMENT_VAULT_lab=$(openssl rand -hex 32)
 V22_REFS=$(DATABASE_URL="postgresql://labroot:$(cat "$lab/pw")@127.0.0.2:5432/zoeskoul" node --import ./packages/db/node_modules/tsx/dist/loader.mjs apps/payment/acceptance/legacy-store.ts)
 export V22_REFS
fi
if [ "$1" = subscription ] || [ "$1" = merchant ] || [ "$1" = vault ] || [ "$1" = offers ] || [ "$1" = recurring ]; then
 export PAYMENT_PUBLIC_ORIGIN=https://payments.zoeskoul.com PAYMENT_RUNTIME=canonical PAYMENT_STRIPE_MODE=live PAYMENT_CONNECT_KEY=sk_live_simulator_only LEARNOIR_STRIPE_SECRET_KEY=sk_live_platform_simulator
 export DATABASE_URL="postgresql://zoeskoul_payment:$(cat "$lab/zoeskoul_payment")@127.0.0.2:5432/zoeskoul"
 if [ "$1" = recurring ]; then
   pnpm --filter @zoeskoul/payment exec vitest run src/recurring.postgres.test.ts
   exit
 fi
 if [ "$1" = vault ]; then
   pnpm --filter @zoeskoul/payment exec vitest run src/storeVault.postgres.test.ts
   exit
 fi
 if [ "$1" = subscription ]; then
   pnpm --filter @zoeskoul/payment exec vitest run src/subscriptions.postgres.test.ts
   exit
 fi
 if [ "$1" = offers ]; then
   V22_OFFERS=1 pnpm --filter @zoeskoul/web exec vitest run src/lib/billing/publishedOffer.postgres.test.ts
   exit
 fi
 pnpm --filter @zoeskoul/payment exec vitest run src/applications.postgres.test.ts src/funding.postgres.test.ts
else
 exit 64
fi
