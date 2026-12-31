#!/bin/sh
# Disposable cluster, private socket only. Never consume a configured database URL.
set -eu
cd "$(dirname "$0")/../.."
root=$(mktemp -d /private/tmp/zoeai-pg.XXXXXXXX)
export PGHOST="$root" PGPORT=5432 PGUSER=zoeai_test PGDATABASE=postgres
unset PGSERVICE PGHOSTADDR PGOPTIONS PGPASSWORD DATABASE_URL ZOEAI_DATABASE_URL
initdb -U "$PGUSER" -D "$root/data" -A trust --no-locale -E UTF8 >"$root/init.log"
pg_ctl -D "$root/data" -l "$root/log" -o "-h '' -k $root -c timezone=UTC" -w start
trap 'pg_ctl -D "$root/data" -m fast -w stop' EXIT
# First rehearse the additive migration on an empty copy of the pinned Prisma schema.
# This separate database contains no fixture shortcuts or product rows.
git show eedcc4b496d3f31a423621554d9be123f716d485:packages/db/prisma/schema.prisma > "$root/baseline.prisma"
(cd packages/db && DATABASE_URL=postgresql://unused:unused@127.0.0.1:1/unused pnpm exec prisma migrate diff --from-empty --to-schema "$root/baseline.prisma" --script) > "$root/schema.sql"
createdb zoeai_schema
psql -Xq -d zoeai_schema -v ON_ERROR_STOP=1 -f "$root/schema.sql"
history_snapshot() {
  psql -XqAt -d zoeai_schema -v ON_ERROR_STOP=1 -f scripts/zoeai/history.sql
}
history_snapshot > "$root/before"
psql -Xq -d zoeai_schema -v ON_ERROR_STOP=1 -v runtime_role=zoeai_runtime \
  -f packages/db/prisma/migrations/20261231100000_zoeai_attempts/migration.sql \
  -f packages/db/prisma/migrations/20261231110000_zoeai_workspace/migration.sql \
  -c 'CREATE ROLE zoeai_runtime NOLOGIN' -f scripts/zoeai/grants.sql \
  -c 'SET ROLE zoeai_runtime' -f scripts/zoeai/preflight.sql
history_snapshot > "$root/after"
cmp "$root/before" "$root/after"
sh scripts/zoeai/restore.sh
if [ "${ZOEAI_PREVIEW:-}" = 1 ]; then
  pnpm --filter @zoeskoul/zoeai build
  ZOEAI_TEST_SOCKET="$root" pnpm --filter @zoeskoul/zoeai exec tsx preview.mts
fi
psql -X -v ON_ERROR_STOP=1 <<'SQL'
CREATE TABLE "PlatformBusiness"(id text,"ownerId" text);
CREATE TABLE "PlatformBusinessMember"("businessId" text,"userId" text,role text,"revokedAt" timestamp);
CREATE TABLE "PlatformBusinessResource"("businessId" text,kind text,"resourceId" text);
CREATE TABLE "PlatformBusinessPermission"("businessId" text,"userId" text,kind text,"resourceId" text,permission text);
CREATE TABLE "MailTenant"(id text,"ownerId" text,enabled boolean);
CREATE TABLE "MailProject"("tenantId" text,"projectId" text);
CREATE TYPE "UserRole" AS ENUM ('admin','user');
CREATE TABLE "User"(id text PRIMARY KEY,roles "UserRole"[]);
CREATE TABLE "ZoeBuildSupportSession"("sessionHash" text,"ticketHash" text,"revokedAt" timestamp,"expiresAt" timestamp,"actorId" text,"targetId" text,"targetEpoch" uuid,"actorEpoch" uuid);
CREATE TABLE "ZoeBuildGenerationAccountAuthority"("userId" text PRIMARY KEY,epoch uuid);
CREATE TABLE "ZoeBuildGenerationSessionAuthority"("userId" text,epoch uuid,"sessionHash" text,"revokedAt" timestamp);
CREATE TABLE "BuildMediaAsset"(id text PRIMARY KEY,"ownerId" text,"buildProjectId" text,"mimeType" text,"byteLength" bigint,sha256 text,state text,visibility text,kind text,"trashedAt" timestamp);
CREATE TABLE "BuildMediaGenerationJob"(id text PRIMARY KEY,"ownerId" text,"buildProjectId" text,"modelId" text,"providerId" text,"requestSha256" text,state text,"providerJobId" text,"pollLeaseId" text,"pollLeaseUntil" timestamp,"videoImportStage" text,"createdAt" timestamp DEFAULT now(),"creditReservationId" text,funding text);
CREATE TABLE "CodeProject"(id text PRIMARY KEY,"currentVersion" int,"ownerId" text,"archivedAt" timestamp);
CREATE TABLE "BuildProject"(id text PRIMARY KEY,"codeProjectId" text,status text);
CREATE TABLE "AiCreditReservation"(id text PRIMARY KEY,"userId" text,"pricingVersionId" text,"idempotencyKey" text,status text);
CREATE TABLE "AiCreditProviderRequest"("clientRequestId" text PRIMARY KEY,"requestSha256" text,provider text,model text,"reservationId" text,"providerResponseId" text,"createdAt" timestamp DEFAULT now());
SQL
psql -X -v ON_ERROR_STOP=1 -f packages/db/prisma/migrations/20261231100000_zoeai_attempts/migration.sql
psql -X -v ON_ERROR_STOP=1 -f packages/db/prisma/migrations/20261231110000_zoeai_workspace/migration.sql
ZOEAI_TEST_SOCKET="$root" pnpm --filter @zoeskoul/zoeai test
