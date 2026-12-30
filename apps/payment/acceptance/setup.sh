#!/usr/bin/env bash
set -euo pipefail
umask 077
lab=/private/tmp/zoe22c/lab
export PGHOST=127.0.0.2 PGPORT=5432 PGUSER=labroot PGPASSWORD=$(cat "$lab/pw") PGDATABASE=zoeskoul
test "$(psql -XAt -d postgres -c 'show data_directory')" = "$lab/data"
createdb zoeskoul
export DATABASE_URL="postgresql://labroot:$PGPASSWORD@127.0.0.2:5432/zoeskoul"
pnpm --filter @zoeskoul/db exec prisma migrate diff --from-empty --to-schema prisma/schema.prisma --script > "$lab/schema.sql"
sed -n '/^CREATE FUNCTION public.zoebuild_reviewed_legacy_subscription/,$p' packages/db/prisma/migrations/20261218110000_reviewed_legacy_subscription_history/migration.sql >> "$lab/schema.sql"
sed -n '/^CREATE FUNCTION public.payment_transition_guard/,$p' packages/db/prisma/migrations/20261229090000_payment_fence/migration.sql >> "$lab/schema.sql"
psql -X -v ON_ERROR_STOP=1 -1 -f "$lab/schema.sql" > "$lab/ddl.log"
psql -X -v ON_ERROR_STOP=1 -f apps/payment/scripts/roles.sql >> "$lab/ddl.log"
