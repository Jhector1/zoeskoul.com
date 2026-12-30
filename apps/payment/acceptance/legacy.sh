#!/usr/bin/env bash
# Exercise opt-in historical contracts only in a second, newly created cluster.
set -euo pipefail
umask 077
[[ $(pg_ctl --version) == *' 17.'* ]]
base=$(mktemp -d /private/tmp/payment-contracts.XXXXXX)
port=55491
unset ADMIN_DATABASE_URL WEB_DATABASE_URL PGHOST PGHOSTADDR PGDATABASE PGPORT PGUSER PGPASSWORD PGSERVICE PGOPTIONS
openssl rand -hex 32 > "$base/password"
initdb -D "$base/data" --locale=C -E UTF8 -U v18local -A scram-sha-256 --pwfile="$base/password" >"$base/init.log"
pg_ctl -D "$base/data" -o "-k $base -h 127.0.0.1 -p $port" -l "$base/pg.log" -w start
trap 'pg_ctl -D "$base/data" -m fast -w stop' EXIT
export PGHOST=127.0.0.1 PGPORT=$port PGUSER=v18local PGPASSWORD=$(cat "$base/password")
test "$(psql -XAt -d postgres -c 'show data_directory')" = "$base/data"
createdb payment_v18
export PGDATABASE=payment_v18
export DATABASE_URL="postgresql://v18local:$PGPASSWORD@127.0.0.1:$port/payment_v18"
pnpm --filter @zoeskoul/db exec prisma migrate diff --from-empty --to-schema prisma/schema.prisma --script >"$base/schema.sql"
sed -n '/^CREATE FUNCTION public.zoebuild_reviewed_legacy_subscription/,$p' packages/db/prisma/migrations/20261218110000_reviewed_legacy_subscription_history/migration.sql >>"$base/schema.sql"
sed -n '/^CREATE FUNCTION public.payment_transition_guard/,$p' packages/db/prisma/migrations/20261229090000_payment_fence/migration.sql >>"$base/schema.sql"
psql -X -1 -v ON_ERROR_STOP=1 -f "$base/schema.sql" > "$base/ddl.log"
psql -X -v ON_ERROR_STOP=1 -f apps/payment/scripts/roles.sql >> "$base/ddl.log"
export PAYMENT_DB_SYSTEM_ID=$(psql -XAt -c 'SELECT system_identifier FROM pg_control_system()')
unset PGHOST PGPORT PGUSER PGPASSWORD PGDATABASE
export NODE_OPTIONS="--require=$PWD/apps/payment/scripts/no-network.cjs"
export BILLING_ACCEPTANCE_RUN=V12J5_VERIFIED_DEVELOPMENT_DATABASE BILLING_ACCEPTANCE_CONFIRMED_DATABASE=payment_v18
export BILLING_ACCEPTANCE_CONFIRMED_ROLE=v18local BILLING_CROSSAPP_ACCEPTANCE_RUN=V12J5B_VERIFIED_DEVELOPMENT_DATABASE
export PAYMENT_DATABASE=payment_v18
python3 apps/payment/scripts/rehearse-authority.py
PAYMENT_TEST_DATABASE=payment_v18 pnpm --filter @zoeskoul/payment exec vitest run --globals src/payment.postgres.test.ts
export PAYMENT_PLATFORM_GENERATION=4 PAYMENT_ENVIRONMENT=test
AI_SETTLEMENT_ACCEPTANCE_RUN=V12J8A_VERIFIED_DEVELOPMENT_DATABASE pnpm --filter @zoeskoul/web exec vitest run src/lib/billing/aiCreditSettlementPostgres.acceptance.test.ts
node packages/db/scripts/run-billing-crossapp-postgres-dev-acceptance.mjs
