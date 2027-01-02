#!/usr/bin/env bash
# New local cluster only. No application credentials or external services.
set -euo pipefail
umask 077
root=$(cd "$(dirname "$0")/../../../.." && pwd)
source "$root/packages/db/scripts/postgres-toolchain.sh"
zoe_postgres_local_toolchain
if [[ "${1:-}" == exchange ]]; then
  exec env -i PATH="$PATH" HOME="$HOME" TMPDIR="${TMPDIR:-/tmp}" CI=1 NEXT_TELEMETRY_DISABLED=1 LC_ALL=C \
    ZOEMAIL_CHROMIUM="${ZOEMAIL_CHROMIUM:?Local Chromium executable required}" ZOE_POSTGRES_BIN="$ZOE_POSTGRES_BIN" bash "$0" --isolated-exchange
fi
cd "$root"
if [[ "${1:-}" == --isolated-exchange && "$ZOE_POSTGRES_MAJOR" != "$ZOE_POSTGRES_ACTIVE_PLATFORM_MAJOR" ]]; then
  echo 'PRODUCTION_SHAPED_EXCHANGE=BLOCKED (active platform release still targets a different major)' >&2
  exit 2
fi
if [[ "${1:-}" == --isolated-exchange || "${ZOEMAIL_BROWSER:-}" == 1 ]]; then
  for file in .env* apps/zoemail/.env* packages/db/.env*; do
    case "$file" in *.example|*.sample) continue;; esac
    [[ ! -f "$file" ]] || { echo 'Clean checkout required'; exit 1; }
  done
fi
if [[ "${1:-}" == --isolated-exchange ]]; then
  node -e 'if(process.versions.node.split(".")[0]!=="22")process.exit(1)'
  (cd apps/zoemail && DATABASE_URL=postgresql://unused@127.0.0.1:1/zoemail_invalid \
    node node_modules/next/dist/bin/next build --webpack)
fi
unset PGHOST PGHOSTADDR PGUSER PGPORT PGDATABASE PGSERVICE PGSERVICEFILE PGOPTIONS PGPASSWORD DATABASE_URL ADMIN_DATABASE_URL WEB_DATABASE_URL
unset ZOEMAIL_PUBLICATION ZOEMAIL_DELIVERY_ARCHIVE ZOEMAIL_SENT_ARCHIVE ZOEMAIL_R2_ARCHIVE ZOEMAIL_R2_ACCOUNT_ID ZOEMAIL_R2_BUCKET ZOEMAIL_R2_ACCESS_KEY_ID ZOEMAIL_R2_SECRET_ACCESS_KEY
scratch=$(mktemp -d /tmp/zoemail.XXXXXXXX)
cleanup() {
  if [[ -n "${observer:-}" ]]; then kill "$observer" 2>/dev/null || true; wait "$observer" || true; fi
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
test "$(psql -XAt postgres -c "SELECT current_setting('server_version_num')::int/10000")" = "$ZOE_POSTGRES_MAJOR"
test "$(psql -XAt postgres -c 'SHOW data_directory')" = "$(cd "$scratch/db" && pwd -P)" || test "$(psql -XAt postgres -c 'SHOW data_directory')" = "$scratch/db"
system_id=$(psql -XAt postgres -c 'SELECT system_identifier FROM pg_control_system()')
ZOE_FRESH_POSTGRES_ADMIN_URL="postgresql://fixture:$(cat "$scratch/password")@127.0.0.1:$PGPORT/postgres" \
  python3 packages/db/scripts/bootstrap-fresh-database.py --new-database "$PGDATABASE" --expected-system-id "$system_id"
sql() { psql -Xq -v ON_ERROR_STOP=1 "$@"; }
base=packages/platform-server/scripts/zoemail
python3 -B packages/db/scripts/postgres-policy.py render-mail-fixture provision > "$scratch/provision-fixture.sql"
sql -f apps/payment/scripts/preflight.sql > "$scratch/before"
sql -f "$base/roles.sql"
sql -f "$base/roles.sql"
diff -u "$scratch/before" <(sql -f apps/payment/scripts/preflight.sql)
echo "Verified repeatable role grants on $(postgres --version)"
sql -f "$base/fixtures.sql"
(unset PGUSER PGDATABASE PGHOST PGPORT
 ZOEMAIL_ADMIN_FIXTURE="$scratch" DATABASE_URL="postgresql://fixture@localhost:55439/zoe_fresh_mail_test?host=$scratch" \
   pnpm exec vitest run packages/platform-server/src/access/business.postgres.test.ts)
if [[ "${1:-}" == --isolated-exchange ]]; then
  (source "$base/exchange-local.sh")
  exit 0
fi
export DATABASE_URL="postgresql://mail_a@localhost:55439/zoe_fresh_mail_test?host=$scratch"
export ZOEMAIL_TEST_SOCKET="$scratch"
(unset PGUSER PGDATABASE PGHOST PGPORT DATABASE_URL
 ZOEMAIL_SITE_FIXTURE="$scratch" DATABASE_URL="postgresql://unused@127.0.0.1:1/zoemail_invalid" pnpm --filter @zoeskoul/zoebuild exec vitest run zoeMailAgent.test.ts)
(unset PGUSER PGDATABASE PGHOST PGPORT
 pnpm exec vitest run packages/platform-server/src/mail/postgres.test.ts)
# A synthetic slot only after the missing-policy regression has run.
sql <<'SQL'
INSERT INTO "PlatformResourceAccount" ("userId",resource,"meteredAt","updatedAt")
VALUES ('owner-a','mail_v1_automations',now(),now());
INSERT INTO "PlatformResourceGrant" (id,"businessId","userId",resource,"sourceKey",units,"startsAt","endsAt")
VALUES (gen_random_uuid()::text,'tenant-a','owner-a','mail_v1_automations','fixture-automation',1,timezone('UTC',now())-interval '1 second',timezone('UTC',now())+interval '1 hour');
SQL
openssl req -x509 -newkey rsa:2048 -nodes -keyout "$scratch/key.pem" -out "$scratch/mail.pem" -days 1 -subj '/CN=mail.example.org' -addext 'subjectAltName=DNS:mail.example.org' 2>/dev/null
(while [[ -f "$scratch/db/postmaster.pid" ]]; do
 sql -Atc "SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND backend_type='client backend' AND pid<>pg_backend_pid()" || break
 sleep 0.25
done) > "$scratch/connections" 2>/dev/null &
observer=$!
(unset PGUSER PGDATABASE PGHOST PGPORT
 NODE_EXTRA_CA_CERTS="$scratch/mail.pem" pnpm --filter @zoeskoul/zoemail exec vitest run --disableConsoleIntercept)
kill "$observer" 2>/dev/null || true
wait "$observer" 2>/dev/null || true
unset observer
awk '/^[0-9]+$/{if($1>peak)peak=$1} END{if(!peak)exit 1; print "METRIC peak database clients="peak}' "$scratch/connections"
sql -Atc "select 'METRIC database bytes='||pg_database_size(current_database())||' mail tables bytes='||sum(pg_total_relation_size(relid)) from pg_stat_user_tables where relname ilike 'mail%'"
sql <<'SQL'
SET SESSION AUTHORIZATION mail_b;
DO $$ DECLARE target text; exposed boolean;
BEGIN
  FOREACH target IN ARRAY ARRAY['MailBox','MailLetter','MailAction','MailContact','MailDesign','MailProjection',
    'MailInquiry','MailForm','MailCampaign','MailDelivery','MailSender','MailConsent','MailMembership','MailSuppression','MailPrivateObject','MailSentArchive','MailPublication','MailDeliveryArtifact']
  LOOP
    EXECUTE format('SELECT EXISTS(SELECT 1 FROM %I WHERE "tenantId" <> ''tenant-b'')',target)
      INTO exposed;
    IF exposed THEN RAISE EXCEPTION 'Cross-tenant visibility for %', target; END IF;
  END LOOP;
END $$;
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION mail_a;
DO $$ BEGIN
  IF (SELECT count(*) FROM "MailPrivateObject" WHERE "verifiedAt" IS NOT NULL)<>5
    OR NOT EXISTS (SELECT FROM "MailSentArchive" WHERE "mimeObjectKey" IS NOT NULL AND mime IS NULL)
    OR has_table_privilege('"MailPublication"','DELETE,UPDATE')
    OR has_table_privilege('"MailDeliveryArtifact"','DELETE')
    OR has_any_column_privilege('"User"','SELECT,UPDATE')
    OR has_any_column_privilege('"PlatformResourceGrant"','SELECT,UPDATE,INSERT')
    OR has_table_privilege('"MailSentArchive"','DELETE')
    OR has_column_privilege('"MailSentArchive"','bytes','UPDATE')
    OR has_table_privilege('"MailPrivateObject"','DELETE')
    OR has_column_privilege('"MailPrivateObject"','namespace','UPDATE')
    OR has_column_privilege('"MailPrivateObject"','sha256','UPDATE')
    THEN RAISE EXCEPTION 'Mail object journal custody failure'; END IF;
  BEGIN
    UPDATE "MailPrivateObject" SET "verifiedAt"=NULL WHERE "verifiedAt" IS NOT NULL;
    RAISE EXCEPTION 'Verified object reset admitted';
  EXCEPTION WHEN check_violation THEN NULL; END;
END $$;
RESET SESSION AUTHORIZATION;
SET SESSION AUTHORIZATION mail_events_a;
DO $$ BEGIN
  IF NOT EXISTS (SELECT id FROM "MailEvent" WHERE "tenantId"='tenant-a')
    OR EXISTS (SELECT id FROM "MailEvent" WHERE "tenantId"<>'tenant-a')
    OR has_column_privilege('"MailEvent"','fingerprint','SELECT')
    OR has_table_privilege('"MailEvent"','INSERT')
    OR has_table_privilege('"MailContact"','SELECT')
    OR has_table_privilege('"MailPrivateObject"','SELECT') OR has_table_privilege('"MailSentArchive"','SELECT') THEN
    RAISE EXCEPTION 'Outbox boundary failure';
  END IF;
END $$;
RESET SESSION AUTHORIZATION;
UPDATE "BuildMediaAsset" SET "trashedAt"=now() WHERE id='pixel';
SET SESSION AUTHORIZATION mail_a;
DO $$ BEGIN
 IF EXISTS (SELECT FROM public.mail_media('tenant-a','build-a','owner-a') WHERE id='pixel')
    OR (SELECT count(*) FROM "MailPublication")<>1 THEN RAISE EXCEPTION 'Publication pin or source eligibility invalid'; END IF;
END $$;
RESET SESSION AUTHORIZATION;
UPDATE "CodeProject" SET "ownerId"='owner-b'  WHERE id='code-a';
SET SESSION AUTHORIZATION mail_a;
DO $$ BEGIN
  IF public.mail_owner_epoch('tenant-a','build-a','owner-a') IS NOT NULL
    OR public.mail_owner_epoch('tenant-a','build-a','owner-b') IS NOT NULL
    THEN RAISE EXCEPTION 'Transferred project authorized'; END IF;
END $$;
RESET SESSION AUTHORIZATION;
UPDATE "CodeProject" SET "ownerId"='owner-a' WHERE id='code-a';
INSERT INTO "CodeProject"(id,"ownerId",title,language,workspace,"updatedAt") VALUES ('code-enroll','owner-a','Enrollment','typescript','{}',now());
INSERT INTO "BuildProject"(id,"codeProjectId","updatedAt") VALUES ('build-enroll','code-enroll',now());
CREATE TEMP TABLE enrollment_before AS SELECT (SELECT count(*) FROM "PlatformResourceGrant") AS grants,
  (SELECT count(*) FROM "PlatformBusinessPermission") AS permissions,
  (SELECT count(*) FROM "PlatformBusinessAudit") AS audit;
SET SESSION AUTHORIZATION mail_a;
DO $$ BEGIN
  IF has_function_privilege('public.platform_bind_owned_project(text,text,text,text)','EXECUTE')
    OR has_table_privilege('"MailProject"','INSERT')
    OR has_table_privilege('"PlatformBusinessResource"','INSERT')
    OR public.mail_enroll_project('tenant-b','owner-b','22222222-2222-4222-8222-222222222222','build-b') IS TRUE
    OR public.mail_enroll_project('tenant-a','owner-a','11111111-1111-4111-8111-111111111111','build-b') IS TRUE
    OR public.mail_enroll_project('tenant-a','owner-a','22222222-2222-4222-8222-222222222222','build-enroll') IS TRUE
    OR NOT public.mail_enroll_project('tenant-a','owner-a','11111111-1111-4111-8111-111111111111','build-enroll')
    OR NOT public.mail_enroll_project('tenant-a','owner-a','11111111-1111-4111-8111-111111111111','build-enroll')
    THEN RAISE EXCEPTION 'Owner project enrollment failure'; END IF;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM public.mail_project_catalog('tenant-a','owner-a','11111111-1111-4111-8111-111111111111') WHERE id='build-enroll' AND title='Enrollment')
    OR EXISTS (SELECT FROM public.mail_project_catalog('tenant-b','owner-b','22222222-2222-4222-8222-222222222222'))
    OR EXISTS (SELECT FROM public.mail_project_catalog('tenant-a','owner-a','22222222-2222-4222-8222-222222222222'))
    OR EXISTS (SELECT FROM public.mail_project_catalog('tenant-a','owner-b','22222222-2222-4222-8222-222222222222'))
    OR has_table_privilege('"MailProject"','SELECT') OR has_table_privilege('"CodeProject"','SELECT')
    THEN RAISE EXCEPTION 'Project catalog scope failure'; END IF;
END $$;
RESET SESSION AUTHORIZATION;
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM "MailProject" WHERE "tenantId"='tenant-a' AND "projectId"='build-enroll')
    OR NOT EXISTS (SELECT FROM "PlatformBusinessResource" WHERE "businessId"='tenant-a' AND kind='project' AND "resourceId"='build-enroll')
    OR (SELECT count(*) FROM "PlatformResourceGrant")<>(SELECT grants FROM enrollment_before)
    OR (SELECT count(*) FROM "PlatformBusinessPermission")<>(SELECT permissions FROM enrollment_before)
    OR (SELECT count(*) FROM "PlatformBusinessAudit")<>(SELECT audit+2 FROM enrollment_before)
    THEN RAISE EXCEPTION 'Enrollment changed grants or duplicated audits'; END IF;
END $$;
INSERT INTO "ZoeBuildGenerationSessionAuthority" ("sessionHash","userId",epoch) VALUES
 (repeat('a',64),'owner-a','11111111-1111-4111-8111-111111111111'),
 (repeat('b',64),'owner-a','11111111-1111-4111-8111-111111111111'),
 (repeat('c',64),'owner-b','22222222-2222-4222-8222-222222222222');
SET SESSION AUTHORIZATION mail_a;
DO $$ BEGIN
  IF has_function_privilege('public.mail_revoke(text,text,uuid)','EXECUTE')
    OR has_table_privilege('"ZoeBuildGenerationSessionAuthority"','UPDATE')
    OR has_table_privilege('"ZoeBuildGenerationAccountAuthority"','UPDATE')
    OR public.mail_revoke_browser('tenant-b','owner-b','22222222-2222-4222-8222-222222222222',jsonb_build_array(repeat('c',64))) IS TRUE
    OR public.mail_revoke_browser('tenant-a','owner-a','22222222-2222-4222-8222-222222222222',jsonb_build_array(repeat('a',64))) IS TRUE
    OR public.mail_revoke_browser('tenant-a','owner-a','11111111-1111-4111-8111-111111111111','["bad"]'::jsonb) IS TRUE
    OR NOT public.mail_revoke_browser('tenant-a','owner-a','11111111-1111-4111-8111-111111111111',jsonb_build_array(repeat('a',64),repeat('c',64)))
    THEN RAISE EXCEPTION 'Scoped browser logout failure'; END IF;
END $$;
RESET SESSION AUTHORIZATION;
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM "ZoeBuildGenerationSessionAuthority" WHERE "sessionHash"=repeat('a',64) AND "revokedAt" IS NOT NULL)
    OR EXISTS (SELECT FROM "ZoeBuildGenerationSessionAuthority" WHERE "sessionHash" IN (repeat('b',64),repeat('c',64)) AND "revokedAt" IS NOT NULL)
    OR NOT EXISTS (SELECT FROM "ZoeBuildGenerationAccountAuthority" WHERE "userId"='owner-a' AND epoch='11111111-1111-4111-8111-111111111111')
    THEN RAISE EXCEPTION 'Browser revocation escaped its scope'; END IF;
END $$;
UPDATE "MailTenant" SET enabled=false WHERE id='tenant-a';
SET SESSION AUTHORIZATION mail_a;
DO $$ BEGIN
  IF EXISTS (SELECT FROM "MailContact") OR EXISTS (SELECT FROM "MailPrivateObject") OR public.mail_owner_epoch('tenant-a','build-a','owner-a') IS NOT NULL
    THEN RAISE EXCEPTION 'Tenant revocation failure'; END IF;
END $$;
SQL
echo "OUTBOX_ISOLATION_AND_REVOCATION=PASS"
sql <<'SQL'
INSERT INTO "CodeProject"(id,"ownerId",title,language,workspace,"updatedAt") VALUES ('code-c','owner-a','Enrollment','typescript','{}',now());
INSERT INTO "BuildProject"(id,"codeProjectId","updatedAt") VALUES ('build-c','code-c',now());
SQL
provision_fixture() {
 local sources='["tenant-c-mail_v1_storage_bytes","tenant-c-mail_v1_mailboxes"]'
 sql -v mode="${2:-provision}" -v approved_sources="${3:-$sources}" -v cluster="$system_id" -v database="$PGDATABASE" -v operator=fixture -v business=tenant-c -v owner=owner-a -v project="$1" -f "$scratch/provision-fixture.sql"
}
if provision_fixture build-c prepare 2>/dev/null; then exit 1; fi
sql <<'SQL'
INSERT INTO "Account"(id,"userId",type,provider,"providerAccountId") VALUES ('fixture-account','owner-a','oidc','keycloak','fixture-subject');
SQL
provision_fixture build-c prepare
provision_fixture build-c prepare
if provision_fixture build-c 2>/dev/null; then exit 1; fi
sql <<'SQL'
INSERT INTO "PlatformBusinessPermission" ("businessId","userId",kind,"resourceId",permission) VALUES ('tenant-c','owner-a','workspace','tenant-c','mail.open');
SQL
if provision_fixture build-c 2>/dev/null; then exit 1; fi
sql <<'SQL'
INSERT INTO "PlatformResourceGrant"(id,"businessId","userId",resource,"sourceKey",units,"startsAt","endsAt")
 SELECT gen_random_uuid()::text,'tenant-c',"userId",resource,'tenant-c-'||resource,units,"startsAt","endsAt"
 FROM "PlatformResourceGrant" WHERE "businessId"='tenant-a' AND resource IN ('mail_v1_storage_bytes','mail_v1_mailboxes');
SQL
if provision_fixture build-c provision '["unapproved"]' 2>/dev/null; then exit 1; fi
if provision_fixture build-b 2>/dev/null; then exit 1; fi
provision_fixture build-c
provision_fixture build-c
test "$(sql -Atc "SELECT count(*) FROM \"MailTenant\" WHERE id='tenant-c' AND NOT enabled AND \"outboxLogin\"<>\"runtimeLogin\"")" = 1
provision_fixture build-c activate
provision_fixture build-c activate
test "$(sql -Atc "SELECT count(*) FROM \"PlatformBusinessAudit\" WHERE \"businessId\"='tenant-c' AND operation='mail.activate'")" = 1
sql -c "UPDATE \"PlatformResourceGrant\" SET \"revokedAt\"=now() WHERE \"businessId\"='tenant-c'"
if provision_fixture build-c activate 2>/dev/null; then exit 1; fi
echo TENANT_PROVISIONING=PASS
# Exercise full restore with the same disposable roles, never the operator database.
# All fixture writers have stopped. Export both sides of the cutoff, seal the
# fixture with a throwaway recipient, and restore only the decrypted copy.
sql -Atf "$base/object-manifest.sql" > "$scratch/manifest.jsonl"
pg_dump -Fc -f "$scratch/acceptance.dump" "$PGDATABASE"
(
 cd "$scratch"
 mkdir clone
 openssl req -new -newkey rsa:2048 -nodes -x509 -days 1 -subj '/CN=fixture-recovery' -keyout recovery.key -out recovery.crt 2>/dev/null
 tar -cf - acceptance.dump manifest.jsonl ???????????????????????????????????????????????????????????????? |
   openssl cms -encrypt -binary -aes-256-gcm -outform DER -out pair.cms recovery.crt
 openssl cms -decrypt -binary -inform DER -in pair.cms -recip recovery.crt -inkey recovery.key -out restored.tar
 tar -xf restored.tar -C clone
 cmp acceptance.dump clone/acceptance.dump
 cmp manifest.jsonl clone/manifest.jsonl
)
createdb zoe_mail_restore_test
pg_restore --exit-on-error -d zoe_mail_restore_test "$scratch/clone/acceptance.dump"
sql -d zoe_mail_restore_test -Atf "$base/object-manifest.sql" > "$scratch/clone/restored.jsonl"
cmp "$scratch/manifest.jsonl" "$scratch/clone/restored.jsonl"
namespace=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/zoemail-r2-test
python3 "$base/verify-objects.py" "$scratch/clone/restored.jsonl" "$scratch/clone" "$namespace" --fixture
staging='SELECT "tenantId","deliveryId",attempt,encode(sha256(payload),$$hex$$) FROM "MailDeliveryArtifact" WHERE payload IS NOT NULL ORDER BY 1,2,3'
sql -Atc "$staging" > "$scratch/staged"
test -s "$scratch/staged"
sql -d zoe_mail_restore_test -Atc "$staging" > "$scratch/staged-copy"
cmp "$scratch/staged" "$scratch/staged-copy"
echo MAIL_STAGING_RESTORE=PASS
# Exercise the pin on the clone only. The original Builder asset is synthetic.
sql -d zoe_mail_restore_test <<'SQL'
DO $$ BEGIN
 IF current_database()<>'zoe_mail_restore_test' OR current_user<>'fixture' OR inet_server_addr() IS NOT NULL
   OR NOT EXISTS (SELECT FROM "MailPublication" p JOIN "MailDesign" d USING ("tenantId","projectId")
     JOIN "MailCampaign" c ON c."tenantId"=d."tenantId" AND c."designId"=d.id AND c.artifact=d.hash
     WHERE p."assetId"='pixel' AND c."approvedAt" IS NOT NULL AND d.html LIKE '%/images/'||p.id::text||'.png%')
 THEN RAISE EXCEPTION 'Missing approved fixture campaign'; END IF;
END $$;
UPDATE "BuildMediaAsset" SET sha256=repeat('f',64),"trashedAt"=now() WHERE id='pixel';
UPDATE "MailTenant" SET enabled=true WHERE id='tenant-a';
SET SESSION AUTHORIZATION mail_a;
DO $$ BEGIN
 IF EXISTS (SELECT FROM public.mail_media('tenant-a','build-a','owner-a') WHERE id='pixel')
 THEN RAISE EXCEPTION 'Stale media reused'; END IF;
END $$;
RESET SESSION AUTHORIZATION;
DELETE FROM "BuildMediaAsset" WHERE id='pixel';
SQL
sql -d zoe_mail_restore_test -Atf "$base/object-manifest.sql" > "$scratch/clone/after-source-removal.jsonl"
cmp "$scratch/manifest.jsonl" "$scratch/clone/after-source-removal.jsonl"
python3 "$base/verify-objects.py" "$scratch/clone/after-source-removal.jsonl" "$scratch/clone" "$namespace" --fixture
echo MAIL_APPROVED_PIN_RESTORE=PASS
journal='SELECT "tenantId",id,status,attempts,"externalId" FROM "MailDelivery" ORDER BY 1,2'
sql -Atc "$journal" > "$scratch/journal"
sql -d zoe_mail_restore_test -Atc "$journal" > "$scratch/restored"
test -s "$scratch/restored"
diff -u "$scratch/journal" "$scratch/restored"
echo JOURNAL_RESTORE=PASS
objects='SELECT "tenantId","objectKey","namespace",kind,sha256,"byteLength","verifiedAt" FROM "MailPrivateObject" ORDER BY 1,2'
sql -Atc "$objects" > "$scratch/objects"
sql -d zoe_mail_restore_test -Atc "$objects" > "$scratch/objects-restored"
test -s "$scratch/objects-restored"
diff -u "$scratch/objects" "$scratch/objects-restored"
echo MAIL_OBJECT_REFERENCE_RESTORE=PASS
archives='SELECT "tenantId","actionId",bytes,"mimeObjectKey" FROM "MailSentArchive" ORDER BY 1,2'
sql -Atc "$archives" > "$scratch/archives"
sql -d zoe_mail_restore_test -Atc "$archives" > "$scratch/archives-restored"
test -s "$scratch/archives-restored"
diff -u "$scratch/archives" "$scratch/archives-restored"
echo MAIL_SUBMISSION_ARCHIVE_RESTORE=PASS
if [[ "${ZOEMAIL_BROWSER:-}" == 1 ]]; then
  # Restore only the disposable identity after the direct SQL revocation checks.
  sql <<'SQL'
UPDATE "MailTenant" SET enabled=true WHERE id='tenant-a';
INSERT INTO "ZoeBuildGenerationSessionAuthority" ("sessionHash","userId",epoch) VALUES
 (repeat('d',64),'owner-a','11111111-1111-4111-8111-111111111111'),
 (repeat('e',64),'owner-a','11111111-1111-4111-8111-111111111111');
UPDATE "ZoeBuildGenerationAccountAuthority" SET epoch='11111111-1111-4111-8111-111111111111' WHERE "userId"='owner-a';
SQL
  (
    unset PGUSER PGDATABASE PGHOST PGPORT
    export ZOEMAIL_SSO_FIXTURE="$scratch" ZOEMAIL_LOCAL=1 ZOEMAIL_BUSINESS=tenant-a
    export AUTH_URL=http://mail.localhost:3006 AUTH_SECRET="$(openssl rand -hex 32)"
    export ZOESKOUL_TRUSTED_BROWSER_ORIGINS="$AUTH_URL" ZOESKOUL_MAIL_ORIGIN="$AUTH_URL"
    export ZOESKOUL_ACCOUNTS_CENTRAL_DEV=true ZOESKOUL_ACCOUNTS_WEBSITE_ORIGIN=http://localhost:3000
    export ZOESKOUL_ACCOUNTS_ORIGIN=http://127.0.0.1:3005 NEXT_TELEMETRY_DISABLED=1
    export ZOESKOUL_BUILD_HANDOFF_REDIS_URL=redis://127.0.0.1:55440/0
    cd apps/zoemail
    start_fixture_redis() {
      redis-server --port 55440 --bind 127.0.0.1 --dir "$scratch" --save "" --appendonly yes --appendfsync always >"$scratch/redis" 2>&1 &
      redis_pid=$!
      for _ in {1..50}; do
        kill -0 "$redis_pid"
        if grep -q 'Ready to accept connections' "$scratch/redis"; then return; fi
        sleep 0.1
      done
      return 1
    }
    redis_pid=""
    trap 'kill "$redis_pid" ${app_pid:+"$app_pid"} 2>/dev/null || true; wait || true' EXIT
    start_fixture_redis
    pnpm exec vitest run tests/logoutFence.test.ts tests/oauthRedis.test.ts
    kill -TERM "$redis_pid"
    wait "$redis_pid"
    redis_pid=""
    start_fixture_redis
    node node_modules/next/dist/bin/next dev --webpack --hostname 127.0.0.1 --port 3006 >"$scratch/next" 2>&1 &
    app_pid=$!
    for _ in {1..100}; do
      kill -0 "$redis_pid" "$app_pid"
      if grep -q "Ready in" "$scratch/next"; then break; fi
      sleep 0.5
    done
    grep -q "Ready in" "$scratch/next"
    pnpm exec vitest run tests/accounts.test.ts || {
      grep -E '^ (GET|POST)|^ZoeMail login unavailable' "$scratch/next" | sed -E 's/\?[^ ]+/[redacted]/g' || true
      exit 1
    }
    node tests/browser.mjs
    echo MAIL_BROWSER=PASS
  )
  sql <<'SQL'
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM "ZoeBuildGenerationSessionAuthority" WHERE "sessionHash"=repeat('d',64) AND "revokedAt" IS NOT NULL)
   OR NOT EXISTS (SELECT FROM "ZoeBuildGenerationSessionAuthority" WHERE "sessionHash"=repeat('e',64) AND "revokedAt" IS NULL)
  THEN RAISE EXCEPTION 'Browser recovery changed the wrong sessions'; END IF;
END $$;
SQL
  echo MAIL_BROWSER_REDIS_RESTART=PASS
fi

echo "ZOEMAIL_DISPOSABLE_POSTGRES_ACCEPTANCE=PASS (major=$ZOE_POSTGRES_MAJOR)"
