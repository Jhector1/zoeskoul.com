#!/usr/bin/env bash
# Concurrent self-service activation and runtime isolation. Bootstrap an empty disposable canonical PostgreSQL cluster once.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../../../.."
source packages/platform-server/scripts/zoemail/disposable-postgres.sh 55437
cluster=$(psql -XAtw postgres -c 'SELECT system_identifier FROM pg_control_system()')
ZOE_FRESH_POSTGRES_ADMIN_URL="postgresql://fixture:$(cat "$scratch/pw")@127.0.0.1:$PGPORT/postgres" \
 python3 packages/db/scripts/bootstrap-fresh-database.py --new-database "$PGDATABASE" --expected-system-id "$cluster" >"$scratch/bootstrap"
count=$(python3 -B -c 'import runpy; print(runpy.run_path("packages/db/scripts/bootstrap-fresh-database.py")["EXPECTED_MIGRATION_COUNT"])')
grep -Fx "MIGRATION_CHECKSUMS=PASS ($count/$count)" "$scratch/bootstrap"
test "$(psql -XAtw postgres -c "SELECT current_setting('server_version_num')::int/10000")" = "$ZOE_POSTGRES_MAJOR"
psql -Xwq -v ON_ERROR_STOP=1 -f packages/platform-server/scripts/zoemail/roles.sql
python3 -B packages/platform-server/scripts/zoemail/test-activation.py
DATABASE_URL="postgresql://fixture:$(cat "$scratch/pw")@127.0.0.1:$PGPORT/$PGDATABASE" \
  node --import ./apps/zoemail/node_modules/tsx/dist/loader.mjs apps/payment/acceptance/mailResources.ts

if [[ "${ZOEMAIL_BROWSER:-}" == 1 ]]; then
  test -x "$ZOEMAIL_CHROMIUM"
  redis-server --bind 127.0.0.1 --port 55441 --dir "$scratch" --save "" --appendonly no >"$scratch/redis" 2>&1 &
  redis_pid=$!
  for i in {1..50}; do
    kill -0 "$redis_pid"
    if grep -q "Ready to accept connections" "$scratch/redis"; then break; fi
    sleep 0.1
  done
  grep -q "Ready to accept connections" "$scratch/redis"
  (
    cd apps/zoemail
    env -i PATH="$PATH" HOME="$HOME" TMPDIR="${TMPDIR:-/tmp}" PGUSER="$PGUSER" PGHOST="$PGHOST" \
      PGPORT="$PGPORT" PGDATABASE="$PGDATABASE" PGPASSFILE="$PGPASSFILE" ZOEMAIL_CHROMIUM="$ZOEMAIL_CHROMIUM" \
      ZOEMAIL_SCREENSHOTS="${ZOEMAIL_SCREENSHOTS:-}" ZOESKOUL_BUILD_HANDOFF_REDIS_URL=redis://127.0.0.1:55441/0 \
      node --import tsx tests/tenantFixture.mjs
  )
fi
