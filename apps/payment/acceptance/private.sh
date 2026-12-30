#!/usr/bin/env bash
set -euo pipefail
umask 077
lab=/private/tmp/zoe22c/lab
unset UPSTASH_REDIS_REST_URL UPSTASH_REDIS_REST_TOKEN PAYMENT_UPSTASH_ORIGIN_SHA256
export PGUSER=labroot PGHOST=127.0.0.2 PGPORT=5432 PGDATABASE=zoeskoul
test "$(PGPASSWORD=$(cat "$lab/pw") psql -XAt -c 'show data_directory')" = "$lab/data"
tenant=$(node -p "require('$lab/fixture.json').tenantId")
[[ $tenant =~ ^[0-9a-f-]{36}$ ]]
if [[ ${1-} != billing ]]; then
PGPASSWORD=$(cat "$lab/pw") psql -X -v ON_ERROR_STOP=1 -c "UPDATE \"User\" SET roles=ARRAY['admin']::\"UserRole\"[] WHERE id='$tenant'"
fi
labquery() { PGPASSWORD=$(cat "$lab/pw") psql -XAt -v ON_ERROR_STOP=1 -c "$1"; }
export ZOEBUILD_AI_STRIPE_PRICE_IDS=$(labquery "SELECT string_agg(p->>'priceId', ',' ORDER BY n) FROM \"PlatformBuilderCatalogRevision\", jsonb_array_elements(plans) WITH ORDINALITY AS items(p,n) WHERE id=(SELECT configuration->>'catalogRevisionId' FROM \"PlatformCapabilityPolicyRevision\" r JOIN \"PlatformCapabilityPolicyHead\" h ON r.id=h.\"revisionId\" WHERE h.product='builder_live_catalog')")
export V22_PACK=$(labquery "SELECT configuration->'packs'->0->>'priceId' FROM \"PlatformCapabilityPolicyRevision\" r JOIN \"PlatformCapabilityPolicyHead\" h ON r.id=h.\"revisionId\" WHERE h.product='builder_credit_topup'")
[[ $ZOEBUILD_AI_STRIPE_PRICE_IDS =~ ^price_[a-z0-9]+,price_[a-z0-9]+,price_[a-z0-9]+$ && $V22_PACK =~ ^price_[a-z0-9_]+$ ]]
unset PGUSER PGHOST PGPORT PGDATABASE
export ZOESKOUL_BUILD_HANDOFF_SECRET=$(openssl rand -hex 40)
export AUTH_SECRET=$(openssl rand -hex 32) AUTH_URL=https://zoeskoul.com AUTH_TRUST_HOST=true
export ZOESKOUL_ACCOUNTS_ENTRY_ENABLED=true ZOESKOUL_ACCOUNTS_LEGACY_SESSION_POLICY=reauthenticate
export ZOESKOUL_BUILD_HANDOFF_REDIS_URL=redis://127.0.0.1:16522/0
export PAYMENT_INTERNAL_ORIGIN=https://127.0.0.1:19722
export NODE_EXTRA_CA_CERTS="$lab/server.crt"
openssl req -x509 -nodes -newkey rsa:2048 -keyout "$lab/server.key" -out "$lab/server.crt" -days 1 -subj /CN=127.0.0.1 -addext subjectAltName=IP:127.0.0.1,DNS:zoeskoul.com,DNS:lab-22d.upstash.io,DNS:payment-internal.zoeskoul.com 2>"$lab/cert.log"
if [[ ${1-} != billing ]]; then bash apps/payment/acceptance/admin.sh; fi
export PAYMENT_KEY_ZOEBUILD=$(openssl rand -hex 32) V22_APP_REQUEST=$(openssl rand -hex 32)
export V22_APP_SCOPE=$(node -e 'const {orderId,other,...ids}=JSON.parse(process.env.V22_FIXTURE);console.log(JSON.stringify({...ids,applicationId:"fixture_app",generation:"2",environment:"live"}))')
apps=$(node -e 'console.log(JSON.stringify([{scope:JSON.parse(process.env.V22_APP_SCOPE),requestKey:process.env.V22_APP_REQUEST,eventKey:require("node:crypto").randomBytes(32).toString("hex"),endpoint:"https://fixture.invalid/events",actions:["subscription","entitlement","register"],operations:["share","revoke","webStatus"]}]))')
worker=$(openssl rand -hex 32)
transport=""
stripe_mode=live
if [[ ${1-} == billing ]]; then
  stripe_mode=""
  transport="--require=$PWD/apps/payment/acceptance/limiter-network.cjs"
  export V22D_TOKEN=$(openssl rand -hex 32)
  if [[ $V22D_CASE != missing ]]; then
    export UPSTASH_REDIS_REST_URL=https://lab-22d.upstash.io UPSTASH_REDIS_REST_TOKEN=$V22D_TOKEN
    export PAYMENT_UPSTASH_ORIGIN_SHA256=$(printf %s "$UPSTASH_REDIS_REST_URL" | shasum -a 256 | cut -d' ' -f1)
  fi
  node apps/payment/acceptance/limiter-lab.mjs > "$lab/limiter.log" 2>&1 &
  limiter=$!
  if [[ $V22D_CASE == unauthorized ]]; then export UPSTASH_REDIS_REST_TOKEN=$(openssl rand -hex 32); fi
fi
PAYMENT_KEY_WORKER=$worker PAYMENT_APPLICATIONS_JSON="$apps" PAYMENT_STRIPE_MODE=$stripe_mode NODE_OPTIONS="$NODE_OPTIONS --require=$PWD/apps/payment/acceptance/provider.cjs $transport" \
ZOEBUILD_AI_STRIPE_PRODUCT_IDS=prod_builder ZOESKOUL_STRIPE_LIVE_PORTAL_CONFIGURATION_ID=bpc_fixture \
ZOEBUILD_AI_CREDIT_FUNDING_MODE=live \
HOSTNAME=127.0.0.1 PORT=19721 PAYMENT_PUBLIC_ORIGIN=https://payments.zoeskoul.com PAYMENT_RUNTIME=canonical  LEARNOIR_STRIPE_SECRET_KEY=sk_live_platform_simulator_only STRIPE_WEBHOOK_SECRET=whsec_fixture_simulator_only  ZOEBUILD_AI_CREDIT_LIVE_PRODUCT_ID=prod_fixture ZOEBUILD_V1_LIVE_REVISION_ID=$(openssl rand -hex 32)  DATABASE_URL="postgresql://zoeskoul_payment:$(cat "$lab/zoeskoul_payment")@zoeskoul-postgres17:5432/zoeskoul"  node apps/payment/.next/standalone/apps/payment/server.js >"$lab/${1:-service}.service.log" 2>&1 &
service=$!
unset UPSTASH_REDIS_REST_URL UPSTASH_REDIS_REST_TOKEN PAYMENT_UPSTASH_ORIGIN_SHA256 V22D_TOKEN
node apps/payment/acceptance/tls.mjs >"$lab/tls.log" 2>&1 &
proxy=$!
trap 'kill "$service" "$proxy" ${limiter:-} 2>/dev/null || true' EXIT
sleep 2
kill -0 "$service" "$proxy"
export DATABASE_URL="postgresql://zoeskoul_app:$(cat "$lab/zoeskoul_app")@127.0.0.2:5432/zoeskoul"
if [[ ${1-} == billing ]]; then
  kill -0 "$limiter"
  V22D_CLIENT=1 NODE_OPTIONS="$NODE_OPTIONS $transport" PAYMENT_KEY_WORKER=$worker pnpm --filter @zoeskoul/payment exec vitest run --config acceptance/billing.config.ts
  if [[ $V22D_CASE == connected ]]; then
    env -i PATH="$PATH" HOME="$HOME" NODE_OPTIONS="$NODE_OPTIONS $transport" NODE_EXTRA_CA_CERTS="$NODE_EXTRA_CA_CERTS" \
      PAYMENT_TEST_DATABASE=isolated22 V22D_CLIENT=1 PAYMENT_KEY_WORKER="$worker" \
      PAYMENT_ENVIRONMENT=live PAYMENT_MERCHANT_GENERATION="$PAYMENT_MERCHANT_GENERATION" \
      PAYMENT_INTERNAL_ORIGIN=https://payment-internal.zoeskoul.com:8443 \
      node --import ./packages/db/node_modules/tsx/dist/loader.mjs apps/payment/scripts/limiter-check.ts
  fi
  case "$V22D_CASE" in
    connected) grep -q '^REDIS_EXECUTED' "$lab/limiter.log" ;;
    unauthorized) grep -q '^REST_REJECTED' "$lab/limiter.log" ;;
    timeout) grep -q '^REST_STALLED' "$lab/limiter.log" ;;
    disconnected) grep -q "^DISCONNECTED" "$lab/limiter.log" ;;
    missing) test ! -s "$lab/limiter.log" ;;
  esac
  exit
fi
if [[ ${1-} == navigation ]]; then
  bash apps/payment/acceptance/navigation.sh
  exit
fi
V22_TLS=1 pnpm --filter @zoeskoul/web exec vitest run src/lib/auth/browserAuthority.postgres.test.ts

env -i PATH="$PATH" NODE_OPTIONS="$NODE_OPTIONS" NODE_EXTRA_CA_CERTS="$NODE_EXTRA_CA_CERTS" \
 PAYMENT_MERCHANT_GENERATION="$PAYMENT_MERCHANT_GENERATION" PAYMENT_ENVIRONMENT="$PAYMENT_ENVIRONMENT" \
 PAYMENT_INTERNAL_ORIGIN="$PAYMENT_INTERNAL_ORIGIN" PAYMENT_KEY_WORKER="$worker" \
 node --import ./packages/db/node_modules/tsx/dist/loader.mjs apps/payment/scripts/worker-once.ts
