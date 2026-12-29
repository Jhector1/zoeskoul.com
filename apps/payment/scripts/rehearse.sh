#!/usr/bin/env bash
# New isolated PostgreSQL cluster only. Retain synthetic history after shutdown.
set -euo pipefail
cd "$(dirname "$0")/../../.."
umask 077
unset ADMIN_DATABASE_URL WEB_DATABASE_URL PGHOST PGDATABASE PGPORT PGUSER PGPASSWORD PGSERVICE
base=$(mktemp -d /tmp/zoe-v18.XXXXXXXX)
export PGDATA="$base/pg"
port=${V18_TEST_PORT:-55491}
[[ "$port" =~ ^[0-9]{5}$ ]] || exit 2
openssl rand -hex 32 >"$base/password"
initdb -D "$PGDATA" --locale=C -E UTF8 -U v18local -A scram-sha-256 --pwfile="$base/password" >"$base/init.log"
pg_ctl -D "$PGDATA" -o "-k $base -h 127.0.0.1 -p $port" -l "$base/pg.log" start
trap 'pg_ctl -D "$PGDATA" -m fast stop; echo "Retained synthetic fixtures in $base"' EXIT
PGPASSWORD=$(cat "$base/password") createdb -U v18local -h 127.0.0.1 -p "$port" payment_v18
export DATABASE_URL="postgresql://v18local:$(cat "$base/password")@127.0.0.1:$port/payment_v18"
export BILLING_ACCEPTANCE_RUN=V12J5_VERIFIED_DEVELOPMENT_DATABASE BILLING_ACCEPTANCE_CONFIRMED_DATABASE=payment_v18
export BILLING_ACCEPTANCE_CONFIRMED_ROLE=v18local BILLING_CROSSAPP_ACCEPTANCE_RUN=V12J5B_VERIFIED_DEVELOPMENT_DATABASE
# Recreate the pre-V18 model snapshot and the SQL-only billing history predicate.
# This is deliberately a schema-upgrade rehearsal, separate from migration-chain replay.
sed '/^\/\/\/ No authority row grants permission/,$d' packages/db/prisma/schema.prisma > "$base/baseline.prisma"
pnpm --filter @zoeskoul/db exec prisma migrate diff --from-empty --to-schema "$base/baseline.prisma" --script > "$base/base.sql"
sed -n '/^CREATE FUNCTION public.zoebuild_reviewed_legacy_subscription/,$p' packages/db/prisma/migrations/20261218110000_reviewed_legacy_subscription_history/migration.sql >> "$base/base.sql"
psql -X -v ON_ERROR_STOP=1 "$DATABASE_URL" -f "$base/base.sql" >"$base/schema.log"
export NODE_OPTIONS="--require=$PWD/apps/payment/scripts/no-network.cjs"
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
psql -X -v ON_ERROR_STOP=1 "$DATABASE_URL" -f apps/payment/scripts/roles.sql >>"$base/upgrade.log"
export PAYMENT_DATABASE=payment_v18
PAYMENT_DB_SYSTEM_ID=$(psql -XAt "$DATABASE_URL" -c "SELECT system_identifier FROM pg_control_system()")
export PAYMENT_DB_SYSTEM_ID
# The HTTP process gets a distinct, synthetic non-owner login, never the setup credential.
export V18_RUNTIME_PASSWORD="$(openssl rand -hex 32)"
psql -X -v ON_ERROR_STOP=1 "$DATABASE_URL" <<'RUNTIME'
\getenv pw V18_RUNTIME_PASSWORD
CREATE ROLE v18runtime LOGIN PASSWORD :'pw' IN ROLE zoe_payment_runtime;
RUNTIME
psql -X -v ON_ERROR_STOP=1 "$DATABASE_URL" -f apps/payment/scripts/audit-roles.sql
python3 apps/payment/scripts/rehearse-authority.py
PAYMENT_TEST_DATABASE=payment_v18 pnpm --filter @zoeskoul/payment test
psql -X "$DATABASE_URL" -f apps/payment/scripts/postflight.sql
if [[ "${1:-}" != "--database-only" ]]; then
  DATABASE_URL="postgresql://v18runtime:$V18_RUNTIME_PASSWORD@127.0.0.1:$port/payment_v18" \
    pnpm --filter @zoeskoul/db exec node --import tsx ../../apps/payment/scripts/smoke.ts
  [[ "$(psql -XAtq -v ON_ERROR_STOP=1 "$DATABASE_URL" -c 'SELECT count(*) FROM "PaymentAdmission"')" == 0 ]]
  echo "RESTRICTED_RUNTIME_DRAIN_PASS"
fi
