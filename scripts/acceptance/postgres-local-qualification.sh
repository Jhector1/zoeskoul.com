#!/usr/bin/env bash
# Only disposable local fixtures. Never reads a production DB or deploys anything.
set -euo pipefail
umask 077
[[ $(id -u) != 0 ]] || { echo 'NONROOT_REQUIRED' >&2; exit 2; }
mode=${1:---database}
[[ $# -le 1 && ( "$mode" == --database || "$mode" == --browser ) ]] || {
  echo 'Usage: bash scripts/acceptance/postgres-local-qualification.sh [--database|--browser]' >&2; exit 2;
}
cd "$(dirname "$0")/../.."
source packages/db/scripts/postgres-toolchain.sh
zoe_postgres_local_toolchain
clean=(env -i PATH="$PATH" HOME="$HOME" TMPDIR="${TMPDIR:-/tmp}" LC_ALL=C CI=1 NEXT_TELEMETRY_DISABLED=1 PGPASSFILE=/dev/null ZOE_POSTGRES_BIN="$ZOE_POSTGRES_BIN")
if [[ "$mode" == --browser ]]; then
  for path in .env* apps/zoemail/.env* packages/db/.env*; do
    case "$path" in *.example|*.sample) continue;; esac
    [[ ! -f "$path" ]] || { echo 'BROWSER_CLEAN_CHECKOUT_REQUIRED' >&2; exit 2; }
  done
  chromium=${ZOEMAIL_CHROMIUM:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}
  [[ "$chromium" == /* && -x "$chromium" ]] || { echo 'BROWSER_BINARY_REQUIRED' >&2; exit 2; }
  command -v redis-server >/dev/null
fi
# Check listeners before any fixture startup. Startup itself must still succeed;
# the probe is not a reservation. Never stop a process occupying a port.
python3 -B - "$mode" <<'PY'
import socket,sys
ports=[55437,55439]
if sys.argv[1]=='--browser':ports += [55440,3006]
for port in ports:
    with socket.socket(socket.AF_INET,socket.SOCK_STREAM) as s:
        try:s.bind(('127.0.0.1',port))
        except OSError:raise SystemExit(f'ACCEPTANCE_PORT_OCCUPIED={port}')
PY
printf '\n===== CANONICAL SOURCE CHECKS =====\n'
git diff --check
"${clean[@]}" python3 -B packages/db/scripts/postgres-policy-test.py
"${clean[@]}" python3 -B packages/db/scripts/bootstrap-fresh-database.py --self-test
"${clean[@]}" python3 -B packages/platform-server/scripts/zoemail/staging-ledger.py --self-test
"${clean[@]}" node --test scripts/isolated-billing-cluster.test.mjs apps/zoebuild/scripts/zoebuild-worker-platform-identity.test.cjs
printf '\n===== TYPES =====\n'
"${clean[@]}" pnpm --filter @zoeskoul/db build
for package in app-config db platform-server accounts payment web zoebuild zoemail; do
  "${clean[@]}" pnpm --filter "@zoeskoul/$package" typecheck
done
printf '\n===== CHANGED RUNTIME REGRESSIONS =====\n'
"${clean[@]}" pnpm exec vitest run packages/app-config/src packages/platform-server/src/auth packages/platform-server/src/billing/platformBuilderStagingPolicy.test.ts --maxWorkers=2
"${clean[@]}" pnpm --filter @zoeskoul/payment test --maxWorkers=2
"${clean[@]}" pnpm --filter @zoeskoul/accounts exec vitest run --maxWorkers=2
"${clean[@]}" pnpm --filter @zoeskoul/zoemail exec vitest run --maxWorkers=2
"${clean[@]}" pnpm --filter @zoeskoul/zoebuild exec vitest run --config vitest.config.ts --maxWorkers=2 \
  apps/zoebuild/src/lib/build/standaloneDatabaseRuntimeAuthority.test.ts \
  apps/zoebuild/src/lib/build/standaloneDevelopmentMigrationAuthority.test.ts \
  apps/zoebuild/src/lib/build/standaloneVerificationDatabaseAuthority.test.ts \
  apps/zoebuild/src/lib/build/standaloneVerifiedSourcePromotion.test.ts \
  apps/zoebuild/src/lib/build/hostedProductionDatabasePreparation.test.ts \
  apps/zoebuild/src/lib/build/hostedProductionRouteGrant.test.ts \
  apps/zoebuild/src/lib/build/hostedProductionRuntimeGrant.test.ts \
  apps/zoebuild/src/lib/build/standaloneExistingDataCopyTransport.test.ts \
  apps/zoebuild/src/lib/billing/productionBuilderCheckoutPolicy.test.ts
printf '\n===== DISPOSABLE MAIL DATABASE ACCEPTANCE =====\n'
if [[ "$mode" == --browser ]]; then
  "${clean[@]}" ZOEMAIL_BROWSER=1 ZOEMAIL_CHROMIUM="$chromium" bash packages/platform-server/scripts/zoemail/test-postgres.sh
else
  "${clean[@]}" bash packages/platform-server/scripts/zoemail/test-postgres.sh
fi
"${clean[@]}" bash packages/platform-server/scripts/zoemail/test-first-tenant.sh
printf '\n===== DISPOSABLE PAYMENT AND BUILDER DATABASE ACCEPTANCE =====\n'
"${clean[@]}" node scripts/run-isolated-billing-postgres.mjs --fresh-local --pg-bin="$ZOE_POSTGRES_BIN"
(cd zoe-infra/hosts/zoebuild/production/deployment
 "${clean[@]}" python3 -B -m unittest -v coordinated_postgres_test.IsolatedSQL)
"${clean[@]}" ZOEBUILD_DATABASE_BROWSER_ACCEPTANCE=DISPOSABLE_LOCAL_ONLY ZOEBUILD_MIGRATION_RECOVERY_ACCEPTANCE=DISPOSABLE_LOCAL_ONLY \
  pnpm --filter @zoeskoul/zoebuild exec vitest run --config vitest.config.ts --maxWorkers=1 \
  apps/zoebuild/src/lib/build/projectDatabaseBrowser.postgres.acceptance.test.ts \
  apps/zoebuild/src/lib/build/standaloneMigrationRecovery.postgres.acceptance.test.ts
git diff --check
printf 'POSTGRES_LOCAL_QUALIFICATION=PASS (target=%s; mode=%s)\n' "$ZOE_POSTGRES_MAJOR" "$mode"
printf 'ACTIVE_PLATFORM_RELEASE_MAJOR=%s (not upgraded by this harness)\n' "$ZOE_POSTGRES_ACTIVE_PLATFORM_MAJOR"
printf 'PRODUCTION_SHAPED_EXCHANGE_CONTROLLER_AND_CUTOVER=NOT_PERFORMED\n'
