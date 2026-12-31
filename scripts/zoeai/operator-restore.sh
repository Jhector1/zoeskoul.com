#!/bin/sh
# Use only a trusted, DBA-reviewed pre-ZoeAI custom archive in an isolated host.
set -eu
umask 077
test "${ZOEAI_APPROVED_RESTORE:-}" = ISOLATED_SANITIZED_COPY || exit 2
test "$#" = 1 && test -f "$1" && test -r "$1" || exit 2
case "$1" in /*) ;; *) exit 2;; esac
cd "$(dirname "$0")/../.."
unset DATABASE_URL ZOEAI_DATABASE_URL PGHOSTADDR PGOPTIONS PGPASSWORD PGSERVICE PGDATABASE PGUSER
base=/private/tmp
test -d "$base" || base=/tmp
root=$(mktemp -d "$base/zoeai-pg.XXXXXXXX")
export PGHOST="$root" PGPORT=5432 PGUSER=zoeai_test PGDATABASE=postgres
cleanup(){
  if [ -f "$root/data/postmaster.pid" ]; then
    pg_ctl -D "$root/data" -m fast -w stop >/dev/null || return 1
  fi
  case "$root" in "$base"/zoeai-pg.????????) rm -rf -- "$root";; esac
}
trap cleanup EXIT
trap 'exit 1' INT TERM HUP
cp "$1" "$root/history.dump"
test "$(shasum -a 256 "$root/history.dump" | cut -d' ' -f1)" = "${ZOEAI_DUMP_SHA256:?}" || exit 2
pg_restore -l "$root/history.dump" >/dev/null
initdb -U "$PGUSER" -D "$root/data" -A trust --no-locale -E UTF8 >"$root/init.log"
pg_ctl -D "$root/data" -l "$root/log" -o "-h '' -k $root -c timezone=UTC" -w start
psql -Xq -v ON_ERROR_STOP=1 -c 'CREATE ROLE zoeai_runtime NOLOGIN'
if ! sh scripts/zoeai/restore.sh --approved-dump >"$root/result" 2>&1; then
  echo "Isolated restore or consistency checks failed. Review the archive and schema privately." >&2
  exit 1
fi
tail -1 "$root/result" | grep -x ISOLATED_RESTORE_CHECKS_PASS
