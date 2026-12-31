#!/bin/bash
# Isolated real PostgreSQL trigger regression; no existing database or network.
set -Eeuo pipefail
umask 077
[[ "$(uname -s)" == Darwin && "$(id -u)" != 0 ]]
cd "$(git rev-parse --show-toplevel)"
OLD='packages/db/prisma/migrations/20261211223000_zoebuild_production_database_journal/migration.sql'
NEW='packages/db/prisma/migrations/20261213130000_zoebuild_initial_verification_journal/migration.sql'
printf '%s  %s\n' '4fab783361fdef3e4121217965559973aebf9fb6c328f35e96fe7bb104068dab' "$OLD" '23362d1c00471bd9a5e3f871e8ab08a30429451642374f1b5c48dd47024fb7c4' "$NEW" | shasum -a 256 -c -
source packages/db/scripts/postgres-toolchain.sh
zoe_postgres_local_toolchain
PGBIN="$ZOE_POSTGRES_BIN"
WORK="$(mktemp -d /tmp/zb-journal.XXXXXX)"
mkdir -m 700 "$WORK/socket"
cleanenv() { env -i PATH="$PGBIN:/usr/bin:/bin" HOME="$HOME" LC_ALL=C "$@"; }
cleanup() {
  if [[ -f "$WORK/data/postmaster.pid" ]]; then
    if ! cleanenv "$PGBIN/pg_ctl" -D "$WORK/data" -m fast -w stop >/dev/null; then
      echo "DISPOSABLE_CLUSTER_STOP_FAILED=$WORK" >&2; return 1
    fi
  fi
  rm -rf -- "$WORK"
}
trap cleanup EXIT
cleanenv "$PGBIN/initdb" -D "$WORK/data" -U zb_journal_acceptance -A trust --no-locale > "$WORK/initdb.log" 2>&1 || { cat "$WORK/initdb.log"; exit 1; }
cat >> "$WORK/data/postgresql.conf" <<EOF
listen_addresses = ''
port = 55439
unix_socket_directories = '$WORK/socket'
unix_socket_permissions = 0700
EOF
cleanenv "$PGBIN/pg_ctl" -D "$WORK/data" -l "$WORK/postgres.log" -w start
p() { cleanenv "$PGBIN/psql" -X -w -v ON_ERROR_STOP=1 -h "$WORK/socket" -p 55439 -U zb_journal_acceptance -d postgres "$@"; }
test "$(p -Atc "SELECT current_setting('server_version_num')::int/10000")" = "$ZOE_POSTGRES_MAJOR"
[[ "$(p -Atc "SELECT current_setting('data_directory')")" == "$WORK/data" ]]
[[ "$(p -Atc "SELECT inet_server_addr() IS NULL AND current_user='zb_journal_acceptance' AND current_setting('listen_addresses')='' ")" == t ]]
echo 'DISPOSABLE_POSTGRES_IDENTITY=PASS'
# Minimal faithful column fixture for the actual trigger, not a platform DB clone.
p <<'SQL'
CREATE TABLE "CodeProject"(id text PRIMARY KEY,"ownerId" text NOT NULL,"currentVersion" integer NOT NULL,visibility text,"scopeKind" text,"shareToken" text,"creationRequestKey" text,"archivedAt" timestamp);
CREATE TABLE "BuildProject"(id text PRIMARY KEY,"codeProjectId" text,"stackId" text,status text);
CREATE TABLE "CodeProjectRevision"("projectId" text,version integer);
CREATE TABLE "BuildRun"(id text PRIMARY KEY,"buildProjectId" text,operation text,status text,"errorCode" text,meta jsonb);
CREATE TABLE "ZoeBuildAgentCheckpoint"("buildProjectId" text,"userId" text,"operationId" text,"sourceVersion" integer,phase text,"commitOutcome" jsonb);
CREATE TABLE "BuildSecret"(id text PRIMARY KEY,"buildProjectId" text);
CREATE TABLE "BuildResource"(id text PRIMARY KEY,"buildProjectId" text,type text,provider text,"providerRef" text,status text,"secretRef" text,config jsonb);
INSERT INTO "CodeProject" VALUES ('c','owner',0,'private','personal',NULL,'zb:initial:v1:12345678-1234-4234-8234-123456789abc',NULL);
INSERT INTO "BuildProject" VALUES ('b','c','tanstack-start-v1','draft');
INSERT INTO "BuildRun" VALUES ('run','b','ai_edit','running',NULL,jsonb_build_object('kind','zoe-agent-execution-v1','userId','owner','sourceVersion',0,'operationId','zb:edit:b:12345678-1234-4234-8234-123456789abc'));
INSERT INTO "ZoeBuildAgentCheckpoint" VALUES ('b','owner','zb:edit:b:12345678-1234-4234-8234-123456789abc',0,'working',NULL);
INSERT INTO "BuildSecret" VALUES ('11111111-1111-4111-8111-111111111111','b'),('22222222-2222-4222-8222-222222222222','b');
CREATE FUNCTION attempt_insert(v jsonb, overrides jsonb DEFAULT '{}'::jsonb) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
INSERT INTO "BuildResource" VALUES ('resource','b','database','zoebuild-independent-postgres-v1',repeat('a',32),'provisioning','zoebuild-secret:v1:11111111-1111-4111-8111-111111111111',jsonb_build_object('schemaVersion',1,'environment','verification','ownerId','owner','clusterSystemId','1234567890','allocationId',repeat('a',32),'migrationSecretRef','zoebuild-secret:v1:22222222-2222-4222-8222-222222222222','attemptId','12345678-1234-4234-8234-123456789abd','snapshotSha256',repeat('b',64),'sourceVersion',v,'expiresAtMs',1890000000000::bigint)||overrides);
END; $$;
CREATE FUNCTION expect_denial(v jsonb, expected text, overrides jsonb DEFAULT '{}'::jsonb) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    PERFORM attempt_insert(v,overrides);
    RAISE EXCEPTION 'EXPECTED_DENIAL_NOT_RAISED';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM IS DISTINCT FROM expected THEN RAISE; END IF;
  END;
END; $$;
SQL
p -f "$OLD"
p <<'SQL'
CREATE TRIGGER "BuildResource_independent_postgres_guard" BEFORE INSERT OR UPDATE OR DELETE ON "BuildResource" FOR EACH ROW EXECUTE FUNCTION zoebuild_guard_independent_database_resource();
SELECT expect_denial('0','APP_DATABASE_JOURNAL_INVALID');
DO $$ BEGIN IF EXISTS(SELECT 1 FROM "BuildResource") THEN RAISE EXCEPTION 'OLD_GUARD_LEFT_RESOURCE'; END IF; END $$;
\echo ORIGINAL_ZERO_REJECTION_REPRODUCED=PASS
SQL
p -f "$NEW"
p <<'SQL'
SELECT expect_denial('-1','APP_DATABASE_JOURNAL_INVALID');
SELECT expect_denial('"0"','APP_DATABASE_VERIFICATION_SCOPE_STALE');
SELECT expect_denial('1','APP_DATABASE_VERIFICATION_SCOPE_STALE');
SELECT expect_denial('0','APP_DATABASE_OWNER_MISMATCH','{"ownerId":"foreign"}');
SELECT expect_denial('0','APP_DATABASE_JOURNAL_INVALID','{"attemptId":"invalid"}');
SELECT expect_denial('0','APP_DATABASE_JOURNAL_INVALID','{"snapshotSha256":"invalid"}');
SELECT expect_denial('0','APP_DATABASE_JOURNAL_INVALID','{"migrationSecretRef":"zoebuild-secret:v1:11111111-1111-4111-8111-111111111111"}');
UPDATE "BuildRun" SET status='failed';
SELECT expect_denial('0','APP_DATABASE_VERIFICATION_SCOPE_STALE');
UPDATE "BuildRun" SET status='running';
UPDATE "ZoeBuildAgentCheckpoint" SET phase='proposal-ready';
SELECT expect_denial('0','APP_DATABASE_VERIFICATION_SCOPE_STALE');
UPDATE "ZoeBuildAgentCheckpoint" SET phase='working';
UPDATE "CodeProject" SET visibility='public';
SELECT expect_denial('0','APP_DATABASE_VERIFICATION_SCOPE_STALE');
UPDATE "CodeProject" SET visibility='private';
UPDATE "CodeProject" SET "archivedAt"=now();
SELECT expect_denial('0','APP_DATABASE_VERIFICATION_SCOPE_STALE');
UPDATE "CodeProject" SET "archivedAt"=NULL;
INSERT INTO "CodeProjectRevision" VALUES ('c',1);
SELECT expect_denial('0','APP_DATABASE_VERIFICATION_SCOPE_STALE');
DELETE FROM "CodeProjectRevision";
UPDATE "BuildSecret" SET "buildProjectId"='foreign' WHERE id='22222222-2222-4222-8222-222222222222';
SELECT expect_denial('0','APP_DATABASE_VAULT_REQUIRED');
UPDATE "BuildSecret" SET "buildProjectId"='b';
\echo INVALID_AND_UNAUTHORIZED_CASES=PASS
SELECT attempt_insert('0');
UPDATE "BuildResource" SET status='ready';
UPDATE "CodeProject" SET "currentVersion"=1;
UPDATE "BuildRun" SET status='succeeded';
UPDATE "BuildResource" SET status='deleting';
UPDATE "BuildResource" SET status='deleted';
DO $$ BEGIN IF (SELECT count(*) FROM "BuildResource" WHERE status='deleted' AND config->>'sourceVersion'='0')<>1 THEN RAISE EXCEPTION 'ZERO_LIFECYCLE_FAILED'; END IF; END $$;
\echo AUTHORIZED_INITIAL_VERIFICATION_LIFECYCLE=PASS
-- Keep the zero row; use a distinct resource identity for the positive revision.
INSERT INTO "BuildResource" SELECT 'saved','b',type,provider,repeat('c',32),'provisioning',"secretRef",config||jsonb_build_object('allocationId',repeat('c',32),'sourceVersion',1,'attemptId','12345678-1234-4234-8234-123456789abe') FROM "BuildResource" WHERE id='resource';
UPDATE "BuildResource" SET status='ready' WHERE id='saved';
DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM "BuildResource" WHERE id='saved' AND status='ready') THEN RAISE EXCEPTION 'POSITIVE_VERSION_REGRESSION'; END IF; END $$;
\echo POSITIVE_VERSION_VERIFICATION=PASS
SQL
echo 'INITIAL_VERIFICATION_JOURNAL_ACCEPTANCE=PASS'
echo 'NO_PRODUCTION_OR_EXISTING_DATABASE_ACCESS=YES'
