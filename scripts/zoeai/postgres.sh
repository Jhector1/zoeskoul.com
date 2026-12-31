#!/bin/sh
# Disposable cluster, private socket only. Never consume a configured database URL.
set -eu
cd "$(dirname "$0")/../.."
root=$(mktemp -d /private/tmp/zoeai-pg.XXXXXXXX)
export PGHOST="$root" PGPORT=5432 PGUSER=zoeai_test PGDATABASE=postgres
unset PGSERVICE PGOPTIONS PGPASSWORD DATABASE_URL ZOEAI_DATABASE_URL
initdb -U "$PGUSER" -D "$root/data" -A trust --no-locale -E UTF8 >"$root/init.log"
pg_ctl -D "$root/data" -l "$root/log" -o "-h '' -k $root -c timezone=UTC" -w start
trap 'pg_ctl -D "$root/data" -m fast -w stop' EXIT
psql -X -v ON_ERROR_STOP=1 <<'SQL'
CREATE TABLE "ZoeBuildGenerationAccountAuthority"("userId" text PRIMARY KEY,epoch uuid);
CREATE TABLE "ZoeBuildGenerationSessionAuthority"("userId" text,epoch uuid,"sessionHash" text,"revokedAt" timestamp);
CREATE TABLE "BuildMediaGenerationJob"(id text PRIMARY KEY,"ownerId" text,"buildProjectId" text,"modelId" text,"providerId" text,"requestSha256" text,state text,"providerJobId" text,"pollLeaseId" text,"pollLeaseUntil" timestamp,"videoImportStage" text,"createdAt" timestamp DEFAULT now(),"creditReservationId" text,funding text);
CREATE TABLE "CodeProject"(id text PRIMARY KEY,"currentVersion" int,"ownerId" text,"archivedAt" timestamp);
CREATE TABLE "BuildProject"(id text PRIMARY KEY,"codeProjectId" text,status text);
CREATE TABLE "AiCreditReservation"(id text PRIMARY KEY,"userId" text,"pricingVersionId" text,"idempotencyKey" text,status text);
CREATE TABLE "AiCreditProviderRequest"("clientRequestId" text PRIMARY KEY,"requestSha256" text,provider text,model text,"reservationId" text,"providerResponseId" text,"createdAt" timestamp DEFAULT now());
SQL
psql -X -v ON_ERROR_STOP=1 -f packages/db/prisma/migrations/20261231100000_zoeai_attempts/migration.sql
ZOEAI_TEST_SOCKET="$root" pnpm --filter @zoeskoul/zoeai test
