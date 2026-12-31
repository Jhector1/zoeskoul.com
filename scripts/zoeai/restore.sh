#!/bin/sh
# Run inside the dedicated, quiescent test cluster from postgres.sh.
set -eu
case "$PGHOST" in /private/tmp/zoeai-pg.????????|/tmp/zoeai-pg.????????) ;; *) exit 2;; esac
test "$(psql -XAt -c 'show data_directory')" = "$PGHOST/data"
sql(){ psql -XqAt -v ON_ERROR_STOP=1 -d "$db" "$@"; }
if [ "$#" -gt 0 ]; then
  test "$#" = 1 && test "$1" = --approved-dump || exit 2
  test "${ZOEAI_APPROVED_RESTORE:-}" = ISOLATED_SANITIZED_COPY || exit 2
else
db=zoeai_history
createdb "$db"
sql -f "$PGHOST/schema.sql" -f scripts/zoeai/synthetic.sql
sql -f scripts/zoeai/history.sql >"$PGHOST/history-source"
pg_dump -Fc -d "$db" -f "$PGHOST/history.dump"
fi
db=zoeai_restored
createdb "$db"
pg_restore -e --single-transaction --no-owner --no-privileges -d "$db" "$PGHOST/history.dump"
if [ "$#" = 1 ]; then
  sql -f scripts/zoeai/history.sql >"$PGHOST/history-source"
  for relation in User BuildProject PlatformBusinessMember MailTenant ZoeBuildChatMessage AiCreditReservation; do
    test "$(sql -c "SELECT EXISTS(SELECT FROM \"$relation\")")" = t
  done
fi
check_history(){
  sql -f scripts/zoeai/history.sql >"$PGHOST/history-restore"
  cmp "$PGHOST/history-source" "$PGHOST/history-restore"
}
check_history
# First run rehearses transactional reversal. The ledger is written atomically
# with DDL. Repeat checks refuse drift and never run an applied file twice.
sql -c 'CREATE TABLE fixture_applied(name text PRIMARY KEY, sha text NOT NULL)'
apply(){
  for path in packages/db/prisma/migrations/*_zoeai_*/migration.sql; do
    sum=$(shasum -a 256 "$path" | cut -d' ' -f1)
    recorded=$(sql -c "SELECT sha FROM fixture_applied WHERE name='$path'")
    if [ -n "$recorded" ]; then test "$recorded" = "$sum"; continue; fi
    sql -1 -f "$path" -c "INSERT INTO fixture_applied VALUES ('$path','$sum')"
  done
}
sql -c BEGIN -f packages/db/prisma/migrations/20261231100000_zoeai_attempts/migration.sql \
 -f packages/db/prisma/migrations/20261231110000_zoeai_workspace/migration.sql -c ROLLBACK
test -z "$(sql -c "SELECT to_regclass('public.\"ZoeAiAttempt\"')")"
check_history
apply
apply
test "$(sql -c 'SELECT count(*) FROM fixture_applied')" = 2
sql -v runtime_role=zoeai_runtime -f scripts/zoeai/grants.sql -f scripts/zoeai/grants.sql -c 'SET ROLE zoeai_runtime' -f scripts/zoeai/preflight.sql
if [ "$#" = 0 ]; then
test "$(sql -c 'SELECT sum("availableDelta"),sum("reservedDelta"),sum("consumedDelta") FROM "AiCreditLedgerEntry"')" = '360|100|40'
test "$(sql -c 'SELECT sum("consumedUnits"),sum("reservedUnits"-"consumedUnits"-"releasedUnits") FROM "AiCreditReservationAllocation"')" = '40|100'
test "$(sql -c 'SELECT "nextStep" FROM "ZoeBuildAgentCheckpoint"')" = 4
test "$(sql -c 'SET ROLE zoeai_runtime' -c 'SELECT count(*) FROM "ZoeAiWorkspaceAccess"')" = 3
test "$(sql -c 'SELECT count(*) FROM "ZoeAiBoundRequest"')" = 1
test "$(sql -c 'SELECT count(*) FROM "ZoeAiPrivateImage"')" = 1
fi
test "$(sql -c 'SELECT count(*) FROM "ZoeAiAttempt"')" = 0
check_history
if [ "$#" = 0 ]; then echo SYNTHETIC_NONEMPTY_RESTORE_PASS; else echo ISOLATED_RESTORE_CHECKS_PASS; fi
