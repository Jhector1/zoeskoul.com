#!/usr/bin/env bash
set -euo pipefail
lab=/private/tmp/zoe22c/lab
test "$PAYMENT_TEST_DATABASE" = isolated22
node - <<'JS'
const net=require('node:net');
for(const port of [3000,3004,3005,19750])net.createServer().listen(port,"127.0.0.1",function(){this.close()});
JS
export ZOESKOUL_BUILD_HANDOFF_SECRET=$(openssl rand -hex 40) AUTH_SECRET=$(openssl rand -hex 32)
export ZOESKOUL_BUILD_HANDOFF_ORIGIN=https://build.zoeskoul.com ZOEBUILD_EDITOR_ORIGIN=https://build.zoeskoul.com
export V22_ACCOUNTS_SECRET=$(openssl rand -hex 32)
export AUTH_TRUST_HOST=true ZOESKOUL_ACCOUNTS_ENTRY_ENABLED=true ZOESKOUL_ACCOUNTS_LEGACY_SESSION_POLICY=reauthenticate
export ZOESKOUL_BUILD_HANDOFF_REDIS_URL=redis://127.0.0.1:16522/0
export DATABASE_URL="postgresql://zoeskoul_app:$(cat "$lab/zoeskoul_app")@127.0.0.2:5432/zoeskoul"
export NODE_OPTIONS="$NODE_OPTIONS --require=$PWD/apps/payment/acceptance/navigation.cjs"
openssl req -x509 -nodes -newkey rsa:2048 -keyout "$lab/nav.key" -out "$lab/nav.crt" -days 1 -subj /CN=localhost 2>"$lab/navcert.log"
pids=()
stop(){ for pid in "${pids[@]}";do kill "$pid" 2>/dev/null || true;done; }
trap stop EXIT
start(){
 (cd "apps/$1"; export AUTH_SECRET="${4:-$AUTH_SECRET}" AUTH_URL="$2"; exec node node_modules/next/dist/bin/next start -H 127.0.0.1 -p "$3") >"$lab/nav-$1.log" 2>&1 &
 pids+=("$!")
}
start accounts https://accounts.zoeskoul.com 3005 "$V22_ACCOUNTS_SECRET"
start web https://zoeskoul.com 3000
start zoebuild https://build.zoeskoul.com 3004
sleep 5
for pid in "${pids[@]}";do kill -0 "$pid";done
V22_NAVIGATION=1 pnpm --filter @zoeskoul/web exec vitest run src/lib/auth/navigation.postgres.test.ts
