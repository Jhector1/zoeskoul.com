#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/../../../.."
for path in .env* apps/zoemail/.env* packages/db/.env*; do
  case "$path" in *.example|*.sample) continue;; esac
  [[ ! -f "$path" ]] || exit 1
done
[[ "$ZOEMAIL_CHROMIUM" = /* && -x "$ZOEMAIL_CHROMIUM" ]]
mkdir -p tmp/v20e22
scratch=$(mktemp -d "$PWD/tmp/v20e22/browser.XXXXXXXX")
trap 'if [[ -n "${pid:-}" ]]; then kill "$pid" 2>/dev/null || true; wait "$pid" || true; fi' EXIT
cd apps/zoemail
export AUTH_SECRET="$(openssl rand -hex 32)" AUTH_URL=http://mail.localhost:3006 ZOEMAIL_LOCAL=1 ZOEMAIL_BUSINESS=tenant-a
export ZOESKOUL_TRUSTED_BROWSER_ORIGINS="$AUTH_URL" ZOESKOUL_MAIL_ORIGIN="$AUTH_URL"
export ZOESKOUL_ACCOUNTS_CENTRAL_DEV=true ZOESKOUL_ACCOUNTS_WEBSITE_ORIGIN=http://localhost:3000
export ZOESKOUL_ACCOUNTS_ORIGIN=http://127.0.0.1:3005 NEXT_TELEMETRY_DISABLED=1
export ZOESKOUL_BUILD_HANDOFF_REDIS_URL=redis://127.0.0.1:1/0 DATABASE_URL=postgresql://unused@127.0.0.1:1/zoemail_invalid
node node_modules/next/dist/bin/next dev --webpack --hostname 127.0.0.1 --port 3006 >"$scratch/next" 2>&1 &
pid=$!
for n in {1..100}; do
  kill -0 "$pid"
  if grep -q 'Ready in' "$scratch/next"; then break; fi
  sleep 0.5
done
grep -q 'Ready in' "$scratch/next"
node tests/browser.mjs
