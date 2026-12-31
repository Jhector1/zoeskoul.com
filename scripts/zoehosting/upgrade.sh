#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
umask 077
root=$(mktemp -d "$PWD/.cache/upgrade.XXXXXXXX")
source_db=${1:?expected a stopped synthetic 223 rehearsal directory}
[[ "$source_db" =~ ^\.cache/rehearse\.[[:alnum:]]+$ ]] && test -f "$source_db/password" && test ! -L "$source_db" || exit 2
test ! -e "$source_db/db/postmaster.pid"
cp -R "$source_db/db" "$root/db"
export PGHOST=127.0.0.1 PGPORT=58442 PGUSER=hosting_test PGDATABASE=zoe_fresh_hosting01 PGPASSWORD="$(cat "$source_db/password")"
pg_ctl -D "$root/db" -o "-p 58442 -h 127.0.0.1 -k '' -c timezone=UTC" -l "$root/log" -w start
trap 'pg_ctl -D "$root/db" -m fast -w stop' EXIT
sql(){ psql -XAtq -v ON_ERROR_STOP=1 "$@"; }
test "$(sql -c 'show data_directory')" = "$root/db"
sql -c 'SELECT count(*) FROM "_prisma_migrations" WHERE finished_at is not null AND rolled_back_at IS NULL'
sql -c 'SELECT count(*) FROM "BuildProject"'
sql -c 'SELECT migration_name FROM "_prisma_migrations" WHERE finished_at is not null ORDER BY migration_name DESC LIMIT 3'
test "$(sql -c 'SELECT count(*) FROM "_prisma_migrations" WHERE finished_at is not null AND rolled_back_at IS NULL')" = 223
sql -c 'SELECT checksum FROM "_prisma_migrations" WHERE finished_at is not null AND rolled_back_at IS NULL ORDER BY migration_name' > "$root/hashes"
cut -d' ' -f1 docs/zoehosting/accepted-223.sha256 > "$root/registry"
diff "$root/registry" "$root/hashes"
fingerprint(){ sql -c 'SELECT md5(string_agg(to_jsonb(x)::text,chr(44) ORDER BY x.id)) FROM "BuildProject" x; SELECT md5(string_agg(to_jsonb(x)::text,chr(44) ORDER BY x.id)) FROM "BuildRun" x'; }
before=$(fingerprint)
export DATABASE_URL="postgresql://$PGUSER:$PGPASSWORD@$PGHOST:$PGPORT/$PGDATABASE"
pnpm --filter @zoeskoul/db exec prisma migrate deploy
test "$(fingerprint)" = "$before"
test "$(sql -c 'SELECT count(*) FROM "_prisma_migrations" WHERE finished_at is not null AND rolled_back_at IS NULL')" = 224
test "$(sql -c "SELECT has_table_privilege('zoehosting_worker','\"BuildResource\"','UPDATE,INSERT')")" = f
pg_dump -Fc -f "$root/synthetic.dump"
createdb zoe_fresh_restore01
pg_restore -e -d zoe_fresh_restore01 "$root/synthetic.dump"
export PGDATABASE=zoe_fresh_restore01
test "$(fingerprint)" = "$before"
test "$(sql -c 'SELECT count(*) FROM "_prisma_migrations" WHERE finished_at is not null AND rolled_back_at IS NULL')" = 224
echo UPGRADE_223_TO_224_AND_RESTORE=PASS
