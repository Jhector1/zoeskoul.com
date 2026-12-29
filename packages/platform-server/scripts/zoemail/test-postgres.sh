#!/usr/bin/env bash
# New local cluster only. No application credentials or external services.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../../../.."
unset PGHOST PGHOSTADDR PGUSER PGPORT PGDATABASE PGSERVICE PGSERVICEFILE PGOPTIONS PGPASSWORD DATABASE_URL ADMIN_DATABASE_URL WEB_DATABASE_URL
scratch=$(mktemp -d /tmp/zoemail.XXXXXXXX)
cleanup() {
  if [[ -f "$scratch/db/postmaster.pid" ]]; then
    pg_ctl -D "$scratch/db" -m fast -w stop >/dev/null || return 1
  fi
  [[ "$scratch" == /tmp/zoemail.???????? ]] && rm -rf -- "$scratch"
}
trap cleanup EXIT
openssl rand -hex 32 > "$scratch/password"
initdb -D "$scratch/db" --no-locale -E UTF8 -U fixture --auth-local=trust --auth-host=scram-sha-256 --pwfile="$scratch/password" >/dev/null
export PGPORT=55439 PGHOST="$scratch" PGUSER=fixture PGDATABASE=zoe_fresh_mail_test
pg_ctl -D "$scratch/db" -l "$scratch/log" -o "-k $scratch -h 127.0.0.1 -p $PGPORT" -w start
system_id=$(LC_ALL=C pg_controldata "$scratch/db" | awk '/Database system identifier/ {print $NF}')
ZOE_FRESH_POSTGRES_ADMIN_URL="postgresql://fixture:$(cat "$scratch/password")@127.0.0.1:$PGPORT/postgres" \
  python3 packages/db/scripts/bootstrap-fresh-database.py --new-database "$PGDATABASE" --expected-system-id "$system_id"
sql() { psql -Xq -v ON_ERROR_STOP=1 "$@"; }
base=packages/platform-server/scripts/zoemail
sql -f apps/payment/scripts/preflight.sql > "$scratch/before"
sql -f "$base/roles.sql"
sql -f "$base/roles.sql"
diff -u "$scratch/before" <(sql -f apps/payment/scripts/preflight.sql)
echo "Verified repeatable role grants on $(postgres --version)"
sql -f "$base/fixtures.sql"
(unset PGUSER PGDATABASE PGHOST PGPORT
 ZOEMAIL_ADMIN_FIXTURE="$scratch" DATABASE_URL="postgresql://fixture@localhost:55439/zoe_fresh_mail_test?host=$scratch" \
   pnpm exec vitest run packages/platform-server/src/access/business.postgres.test.ts)
export DATABASE_URL="postgresql://mail_a@localhost:55439/zoe_fresh_mail_test?host=$scratch"
export ZOEMAIL_TEST_SOCKET="$scratch"
(unset PGUSER PGDATABASE PGHOST PGPORT
 pnpm exec vitest run packages/platform-server/src/mail/postgres.test.ts)
sql <<'SQL'
SET SESSION AUTHORIZATION mail_events_a;
DO $$ BEGIN
  IF NOT EXISTS (SELECT id FROM "MailEvent" WHERE "tenantId"='tenant-a')
    OR EXISTS (SELECT id FROM "MailEvent" WHERE "tenantId"<>'tenant-a')
    OR has_column_privilege('"MailEvent"','fingerprint','SELECT')
    OR has_table_privilege('"MailEvent"','INSERT')
    OR has_table_privilege('"MailContact"','SELECT') THEN
    RAISE EXCEPTION 'Outbox boundary failure';
  END IF;
END $$;
RESET SESSION AUTHORIZATION;
UPDATE "CodeProject" SET "ownerId"='owner-b' WHERE id='code-a';
SET SESSION AUTHORIZATION mail_a;
DO $$ BEGIN
  IF public.mail_owner_epoch('tenant-a','build-a','owner-a') IS NOT NULL
    OR public.mail_owner_epoch('tenant-a','build-a','owner-b') IS NOT NULL
    THEN RAISE EXCEPTION 'Transferred project authorized'; END IF;
END $$;
RESET SESSION AUTHORIZATION;
UPDATE "CodeProject" SET "ownerId"='owner-a' WHERE id='code-a';
SET SESSION AUTHORIZATION mail_a;
DO $$ BEGIN
  IF NOT public.mail_revoke('tenant-a','owner-a','11111111-1111-4111-8111-111111111111')
    OR public.mail_revoke('tenant-a','owner-a','11111111-1111-4111-8111-111111111111') IS TRUE
    OR public.mail_revoke('tenant-b','owner-b','22222222-2222-4222-8222-222222222222') IS TRUE
    THEN RAISE EXCEPTION 'Scoped logout failure'; END IF;
END $$;
RESET SESSION AUTHORIZATION;
UPDATE "MailTenant" SET enabled=false WHERE id='tenant-a';
SET SESSION AUTHORIZATION mail_a;
DO $$ BEGIN
  IF EXISTS (SELECT FROM "MailContact") OR public.mail_owner_epoch('tenant-a','build-a','owner-a') IS NOT NULL
    THEN RAISE EXCEPTION 'Tenant revocation failure'; END IF;
END $$;
SQL
echo "OUTBOX_ISOLATION_AND_REVOCATION=PASS"
