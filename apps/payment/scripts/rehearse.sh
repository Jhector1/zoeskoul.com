#!/usr/bin/env bash
# New isolated PostgreSQL cluster only. Retain synthetic history after shutdown.
set -euo pipefail
cd "$(dirname "$0")/../../.."
umask 077
mode=${1:-}
case "$mode" in ''|--database-only|--current-schema-only) ;; *) echo 'Unsupported rehearsal mode' >&2; exit 2;; esac
unset ADMIN_DATABASE_URL WEB_DATABASE_URL PGHOST PGHOSTADDR PGDATABASE PGPORT PGUSER PGPASSWORD PGSERVICE PGSERVICEFILE
# Do not let Prisma or the application load developer service credentials.
test -z "$(find apps/payment apps/web packages/db -maxdepth 1 -name '.env*' ! -name '*.example' -print -quit)"
base=$(mktemp -d /tmp/zoe-v18.XXXXXXXX)
export PGDATA="$base/pg"
port=${V18_TEST_PORT:-55491}
[[ "$port" =~ ^[0-9]{5}$ ]] || exit 2
openssl rand -hex 32 >"$base/password"
initdb -D "$PGDATA" --locale=C -E UTF8 -U v18local -A scram-sha-256 --pwfile="$base/password" >"$base/init.log"
pg_ctl -D "$PGDATA" -o "-k $base -h 127.0.0.1 -p $port" -l "$base/pg.log" start
trap 'pg_ctl -D "$PGDATA" -m fast stop; echo "Retained synthetic fixtures in $base"' EXIT
admin_url="postgresql://v18local:$(cat "$base/password")@127.0.0.1:$port/postgres"
actual_data=$(psql -XAtq -v ON_ERROR_STOP=1 "$admin_url" -c 'SHOW data_directory')
[[ "$(cd "$actual_data" && pwd -P)" = "$(cd "$PGDATA" && pwd -P)" ]]
system_id=$(psql -XAtq -v ON_ERROR_STOP=1 "$admin_url" -c 'SELECT system_identifier FROM pg_control_system()')
if [[ "$mode" = --current-schema-only ]]; then
  # Use the complete, checksum-guarded migration chain, not a truncated schema.
  # The historical Vitest suite deliberately requires the name payment_v18.
  ZOE_FRESH_POSTGRES_ADMIN_URL="$admin_url" python3 -B packages/db/scripts/bootstrap-fresh-database.py \
    --new-database zoe_fresh_payment_v18 --expected-system-id "$system_id"
  [[ "$(psql -XAtq -v ON_ERROR_STOP=1 "$admin_url" -c 'SELECT system_identifier FROM pg_control_system()')" = "$system_id" ]]
  psql -X -v ON_ERROR_STOP=1 "$admin_url" -c 'ALTER DATABASE zoe_fresh_payment_v18 RENAME TO payment_v18'
  echo 'PAYMENT_CURRENT_SCHEMA_MIGRATIONS=PASS'
else
  PGPASSWORD=$(cat "$base/password") createdb -U v18local -h 127.0.0.1 -p "$port" payment_v18
fi
export DATABASE_URL="postgresql://v18local:$(cat "$base/password")@127.0.0.1:$port/payment_v18"
export BILLING_ACCEPTANCE_RUN=V12J5_VERIFIED_DEVELOPMENT_DATABASE BILLING_ACCEPTANCE_CONFIRMED_DATABASE=payment_v18
export BILLING_ACCEPTANCE_CONFIRMED_ROLE=v18local BILLING_CROSSAPP_ACCEPTANCE_RUN=V12J5B_VERIFIED_DEVELOPMENT_DATABASE
export NODE_OPTIONS="--require=$PWD/apps/payment/scripts/no-network.cjs"
if [[ "$mode" != --current-schema-only ]]; then
  # Use the real pre-authority schema from Git rather than a positional slice of
  # today's schema. Refuse ambiguous or unavailable history.
  migration=packages/db/prisma/migrations/20261228090000_payment_authority/migration.sql
  intro=$(git log --full-history --no-merges --diff-filter=A --format=%H HEAD -- "$migration")
  [[ "$intro" =~ ^[0-9a-f]{40}$ ]] || { echo 'PAYMENT_HISTORICAL_BASELINE_UNRESOLVED' >&2; exit 2; }
  revision=$(git rev-parse "$intro^1")
  if git cat-file -e "$revision:$migration" 2>/dev/null; then exit 2; fi
  git show "$revision:packages/db/prisma/schema.prisma" > "$base/baseline.prisma"
  if grep -q '^model PaymentAuthority ' "$base/baseline.prisma"; then exit 2; fi
  echo "PAYMENT_HISTORICAL_SCHEMA_REVISION=$revision"
  # This remains a historical upgrade rehearsal, separate from current-schema tests.
  pnpm --filter @zoeskoul/db exec prisma migrate diff --from-empty --to-schema "$base/baseline.prisma" --script > "$base/base.sql"
  sed -n '/^CREATE FUNCTION public.zoebuild_reviewed_legacy_subscription/,$p' packages/db/prisma/migrations/20261218110000_reviewed_legacy_subscription_history/migration.sql >> "$base/base.sql"
  psql -X -v ON_ERROR_STOP=1 "$DATABASE_URL" -f "$base/base.sql" >"$base/schema.log"
  node packages/db/scripts/run-billing-crossapp-postgres-dev-acceptance.mjs
  AI_SETTLEMENT_ACCEPTANCE_RUN=V12J8A_VERIFIED_DEVELOPMENT_DATABASE pnpm --filter @zoeskoul/web exec vitest run src/lib/billing/aiCreditSettlementPostgres.acceptance.test.ts
  psql -X "$DATABASE_URL" -f apps/payment/scripts/preflight.sql >"$base/before"
  psql -X -v ON_ERROR_STOP=1 -1 "$DATABASE_URL" -f packages/db/prisma/migrations/20261228090000_payment_authority/migration.sql >"$base/upgrade.log"
  psql -X "$DATABASE_URL" -f apps/payment/scripts/preflight.sql >"$base/after"
  diff -u "$base/before" "$base/after"
  echo "Existing billing fingerprints preserved"
  psql -X -v ON_ERROR_STOP=1 -1 "$DATABASE_URL" -f packages/db/prisma/migrations/20261229090000_payment_fence/migration.sql >>"$base/upgrade.log"
  psql -X "$DATABASE_URL" -f apps/payment/scripts/preflight.sql >"$base/after-fence"
  diff -u "$base/before" "$base/after-fence"
fi
psql -X -v ON_ERROR_STOP=1 "$DATABASE_URL" -f apps/payment/scripts/roles.sql >>"$base/upgrade.log"
# Required by the Connect consent scenario; this DDL is outside Prisma.
psql -X -v ON_ERROR_STOP=1 "$DATABASE_URL" -f apps/payment/scripts/subscription-consent.sql >>"$base/upgrade.log"
export PAYMENT_DATABASE=payment_v18
PAYMENT_DB_SYSTEM_ID=$(psql -XAt "$DATABASE_URL" -c "SELECT system_identifier FROM pg_control_system()")
export PAYMENT_DB_SYSTEM_ID
[[ "$PAYMENT_DB_SYSTEM_ID" = "$system_id" ]]
# The HTTP process gets a distinct, synthetic non-owner login, never the setup credential.
export V18_RUNTIME_PASSWORD="$(openssl rand -hex 32)"
psql -X -v ON_ERROR_STOP=1 "$DATABASE_URL" <<'RUNTIME'
\getenv pw V18_RUNTIME_PASSWORD
CREATE ROLE v18runtime LOGIN PASSWORD :'pw' IN ROLE zoe_payment_runtime;
RUNTIME
psql -X -v ON_ERROR_STOP=1 "$DATABASE_URL" -f apps/payment/scripts/audit-roles.sql
python3 apps/payment/scripts/rehearse-authority.py
if [[ "$mode" = --current-schema-only ]]; then
  PAYMENT_TEST_DATABASE=payment_v18 pnpm --filter @zoeskoul/payment exec vitest run src/payment.postgres.test.ts \
    --reporter=default --reporter=json --outputFile="$base/payment-current.json"
  python3 -B - "$base/payment-current.json" <<'RESULT'
import json, sys
with open(sys.argv[1]) as report:
    data = json.load(report)
if not (data['success'] and data['numTotalTests'] >= 18
        and data['numPassedTests'] == data['numTotalTests']
        and data['numFailedTests'] == data['numPendingTests'] == data['numTodoTests'] == 0):
    raise SystemExit('PAYMENT_CURRENT_SCHEMA_TESTS_INCOMPLETE')
print(f"PAYMENT_CURRENT_SCHEMA_TESTS={data['numPassedTests']} PASS (0 skipped)")
RESULT
else
  PAYMENT_TEST_DATABASE=payment_v18 pnpm --filter @zoeskoul/payment test
fi
psql -X "$DATABASE_URL" -f apps/payment/scripts/postflight.sql
if [[ "$mode" = --current-schema-only ]]; then
  echo "PAYMENT_CURRENT_SCHEMA_ACCEPTANCE=PASS"
elif [[ "$mode" != --database-only ]]; then
  DATABASE_URL="postgresql://v18runtime:$V18_RUNTIME_PASSWORD@127.0.0.1:$port/payment_v18" \
    pnpm --filter @zoeskoul/db exec node --import tsx ../../apps/payment/scripts/smoke.ts
  [[ "$(psql -XAtq -v ON_ERROR_STOP=1 "$DATABASE_URL" -c 'SELECT count(*) FROM "PaymentAdmission"')" == 0 ]]
  echo "RESTRICTED_RUNTIME_DRAIN_PASS"
fi
