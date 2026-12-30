# Sourced exclusively from test-postgres.sh after canonical bootstrap and fixture setup.
# Prepare a disposable production-shaped login. The fixture cluster is private.
[[ "$scratch" == /tmp/zoemail.???????? && "$PGHOST" == "$scratch" && "$PGDATABASE" == zoe_fresh_mail_test ]]
test "$(sql -Atc 'SELECT system_identifier FROM pg_control_system()')" = "$system_id"
test "$(sql -Atc 'SHOW data_directory')" = "$scratch/db" || test "$(sql -Atc 'SHOW data_directory')" = "$(cd "$scratch/db" && pwd -P)"
ZOEMAIL_TEST_PG_ADDRESS=$(python3 - <<'ADDR'
import socket
for ip in ('127.0.0.1','127.0.0.2'):
    with socket.socket() as s:
        try: s.bind((ip,5432))
        except OSError: continue
        print(ip)
        break
else: raise SystemExit('An unused loopback listener on port 5432 is required')
ADDR
)
export ZOEMAIL_TEST_PG_ADDRESS
key=$(printf '%s' tenant-a | shasum -a 256 | cut -c1-32)
login=zoe_mail_tenant_$key
openssl rand -hex 32 > "$scratch/runtime-password"
sql <<SQL
INSERT INTO "ZoeBuildGenerationSessionAuthority" ("sessionHash","userId",epoch)
VALUES (repeat('c',64),'owner-a','11111111-1111-4111-8111-111111111111');
CREATE ROLE $login LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 8 PASSWORD '$(cat "$scratch/runtime-password")';
GRANT zoe_mail_runtime TO $login WITH INHERIT TRUE, SET FALSE, ADMIN FALSE;
GRANT EXECUTE ON FUNCTION pg_catalog.pg_control_system() TO $login;
UPDATE "MailTenant" SET "runtimeLogin"='$login' WHERE id='tenant-a';
SQL
sql postgres -c 'ALTER DATABASE zoe_fresh_mail_test RENAME TO zoeskoul'
pg_ctl -D "$scratch/db" -m fast -w stop >/dev/null
if [[ "$ZOEMAIL_TEST_PG_ADDRESS" == 127.0.0.2 ]]; then
  echo "host zoeskoul $login 127.0.0.2/32 scram-sha-256" >> "$scratch/db/pg_hba.conf"
fi
pg_ctl -D "$scratch/db" -l "$scratch/log" -o "-k $scratch -h $ZOEMAIL_TEST_PG_ADDRESS -p 5432" -w start
test "$(sql -p 5432 -At postgres -c 'SELECT system_identifier FROM pg_control_system()')" = "$system_id"

(
[[ "$scratch" == /tmp/zoemail.???????? ]]
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj '/CN=fixture.invalid' \
  -keyout "$scratch/loopback.key" -out "$scratch/loopback.crt" 2>/dev/null
cd apps/zoemail
export ZOEMAIL_TEST_SOCKET="$scratch"
export ZOEMAIL_EXCHANGE_FIXTURE="$scratch"
export NODE_ENV=production ZOEMAIL_BUSINESS=tenant-a ZOEMAIL_RUNTIME_LOGIN="$login" ZOEMAIL_DB_SYSTEM_ID="$system_id"
export AUTH_URL=https://mail.zoeskoul.com AUTH_SECRET="$(openssl rand -hex 32)" ZOEMAIL_PRODUCTION_ENABLED=1
export ZOESKOUL_MAIL_ORIGIN="$AUTH_URL" ZOESKOUL_TRUSTED_BROWSER_ORIGINS="$AUTH_URL"
export ZOESKOUL_ACCOUNTS_CENTRAL_PROD=true ZOESKOUL_ACCOUNTS_CENTRAL_STAGING=false ZOESKOUL_ACCOUNTS_ENTRY_ENABLED=true
export ZOESKOUL_ACCOUNTS_LEGACY_SESSION_POLICY=reauthenticate ZOESKOUL_ACCOUNTS_WEBSITE_ORIGIN=https://zoeskoul.com
export ZOESKOUL_ACCOUNTS_ORIGIN=https://accounts.zoeskoul.com
redis_pass=$(openssl rand -hex 32)
export ZOESKOUL_BUILD_HANDOFF_REDIS_URL="redis://:$redis_pass@zoebuild-handoff-redis:6379/0"
export DATABASE_URL="postgresql://$ZOEMAIL_RUNTIME_LOGIN:$(cat "$scratch/runtime-password")@zoeskoul-postgres17:5432/zoeskoul"
unset PGUSER PGDATABASE PGHOST PGPORT
printf 'requirepass %s\n' "$redis_pass" > "$scratch/redis.conf"
redis-server "$scratch/redis.conf" --port 6379 --bind 127.0.0.1 --save "" --dir "$scratch" >"$scratch/session-redis" 2>&1 &
redis_pid=$!
trap 'kill "$redis_pid" ${app_pid:+"$app_pid"} 2>/dev/null || true; wait || true' EXIT
for _ in {1..80}; do
  kill -0 "$redis_pid"
  if grep -q 'Ready to accept connections' "$scratch/session-redis"; then break; fi
  sleep .1
done
grep -q 'Ready to accept connections' "$scratch/session-redis"
node --require ./tests/exchange-loopback.cjs node_modules/next/dist/bin/next start --hostname 127.0.0.1 --port 3006 >"$scratch/session-next" 2>&1 &
app_pid=$!
for _ in {1..100}; do
  kill -0 "$app_pid" "$redis_pid"
  if grep -q 'Ready in' "$scratch/session-next"; then break; fi
  sleep .2
done
grep -q 'Ready in' "$scratch/session-next"
NODE_OPTIONS="--require=$PWD/tests/exchange-loopback.cjs" node_modules/.bin/vitest run tests/realExchange.test.ts
)
test "$(sql -p 5432 -At zoeskoul -c "SELECT count(*) FROM \"ZoeBuildGenerationSessionAuthority\" WHERE \"sessionHash\"=repeat('c',64) AND \"revokedAt\" IS NOT NULL")" = 1
echo 'RESTRICTED_MAIL_SESSION_EXCHANGE=PASS'
