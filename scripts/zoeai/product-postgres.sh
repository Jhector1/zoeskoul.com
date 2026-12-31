#!/bin/bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
unset PGHOSTADDR PGOPTIONS PGSERVICE PGPASSWORD DATABASE_URL
root=$(mktemp -d /private/tmp/zoe-working-XXXXXXXX)
export ZOEAI_BUILD_FIXTURE="$root" PGHOST="$root" PGPORT=55438 PGUSER=zoeai_fixture PGDATABASE=postgres LC_ALL=C
openssl rand -hex 32 > "$root/password"
initdb -U "$PGUSER" -D "$root/data" --auth-local=trust --auth-host=scram-sha-256 --pwfile="$root/password" --no-locale -E UTF8 > "$root/init.log"
pg_ctl -D "$root/data" -l "$root/log" -o "-h 127.0.0.1 -p 55438 -k $root -c timezone=UTC" -w start
trap 'pg_ctl -D "$root/data" -m fast -w stop' EXIT
test "$(psql -XAt -c 'show data_directory')" = "$root/data"
createdb zoe_working_test
createdb learnoir_db
export DATABASE_URL="postgresql://$PGUSER:$(cat "$root/password")@127.0.0.1:$PGPORT/learnoir_db"
test "$(psql -XAt "$DATABASE_URL" -c 'show data_directory')" = "$root/data"
pnpm --filter @zoeskoul/db exec prisma migrate diff --from-empty --to-schema prisma/schema.prisma --script > "$root/schema.sql"
psql -Xq -d learnoir_db -v ON_ERROR_STOP=1 -f "$root/schema.sql"
psql -Xq -d learnoir_db -v ON_ERROR_STOP=1 <<'SQL'
INSERT INTO "User"(id,"updatedAt") VALUES ('cmt4l07dg000cgqdlou8oshpk',now());
INSERT INTO "CodeProject"(id,"ownerId",title,language,workspace,"currentVersion","updatedAt") VALUES ('code','cmt4l07dg000cgqdlou8oshpk','Fixture','web','{}',2,now());
INSERT INTO "BuildProject"(id,"codeProjectId","updatedAt") VALUES ('cmx5gxu68000l84dlzui4kr4a','code',now());
SQL
export ZOEBUILD_AGENT_EXECUTION_ACCEPTANCE=LOCAL_ONLY ZOEBUILD_AGENT_CHECKPOINT_ACCEPTANCE=LOCAL_ONLY
pnpm --filter @zoeskoul/zoebuild exec vitest run zoeAgentCheckpointStore.postgres.acceptance.test.ts zoeAgentExecution.postgres.acceptance.test.ts --maxWorkers=1
ZOEBUILD_WORKING_PG=LOCAL_ONLY DATABASE_URL="postgresql://$PGUSER@localhost:$PGPORT/zoe_working_test?host=$root" \
 pnpm --filter @zoeskoul/zoebuild exec vitest run zoeWorkingPreview.postgres.acceptance.test.ts
