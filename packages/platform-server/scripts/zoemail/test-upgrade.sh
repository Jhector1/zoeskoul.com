#!/usr/bin/env bash
# Concurrent self-service activation and runtime isolation. Bootstrap an empty disposable canonical PostgreSQL cluster once.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../../../.."
source packages/platform-server/scripts/zoemail/disposable-postgres.sh 55439
cluster=$(psql -XAtw postgres -c 'SELECT system_identifier FROM pg_control_system()')
base=496528f3203a4039cf23cf82015f4a7c4dce47af
git archive "$base" packages/db package.json pnpm-workspace.yaml | tar -x -C "$scratch"
ln -s "$PWD/packages/db/node_modules" "$scratch/packages/db/node_modules"
ln -s "$PWD/node_modules" "$scratch/node_modules"
ZOE_FRESH_POSTGRES_ADMIN_URL="postgresql://fixture:$(cat "$scratch/pw")@127.0.0.1:$PGPORT/postgres" \
 python3 "$scratch/packages/db/scripts/bootstrap-fresh-database.py" --new-database "$PGDATABASE" --expected-system-id "$cluster" >"$scratch/bootstrap"
grep -Fx 'MIGRATION_CHECKSUMS=PASS (224/224)' "$scratch/bootstrap"
check_history(){
  test "$(psql -XAtw -c 'SELECT system_identifier FROM pg_control_system()')" = "$cluster"
  psql -XAtw -v ON_ERROR_STOP=1 -f packages/platform-server/scripts/zoemail/ledger.sql >"$scratch/ledger"
  python3 -B packages/platform-server/scripts/zoemail/review-inventory.py --ledger "$scratch/ledger" --expect-count "$1"
}
check_history 224
psql -Xqw -v ON_ERROR_STOP=1 -c "INSERT INTO \"User\"(id,\"updatedAt\") VALUES ('preserve-on-upgrade',now())"
export DATABASE_URL="postgresql://fixture:$(cat "$scratch/pw")@127.0.0.1:$PGPORT/$PGDATABASE"
for action in deploy status deploy; do
  test "$(psql -XAtw -c 'SELECT system_identifier FROM pg_control_system()')" = "$cluster"
  pnpm --dir packages/db exec prisma migrate "$action"
  check_history 228
done
pnpm --dir packages/db exec prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code
test "$(psql -XAtw -c "select count(*) from \"User\" where id='preserve-on-upgrade'")" = 1
echo ADDITIVE_UPGRADE_AND_SENTINEL=PASS
psql -Xwq -v ON_ERROR_STOP=1 -f packages/platform-server/scripts/zoemail/roles.sql
python3 -B packages/platform-server/scripts/zoemail/test-activation.py
