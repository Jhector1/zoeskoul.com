# Sourced only by isolated acceptance scripts, from the repository root.
source packages/db/scripts/postgres-toolchain.sh
zoe_postgres_local_toolchain
unset PGHOSTADDR PGOPTIONS PGPASSWORD PGSERVICE PGSERVICEFILE DATABASE_URL ADMIN_DATABASE_URL WEB_DATABASE_URL
unset PGPASSFILE
scratch=$(mktemp -d /tmp/zoemail-first.XXXXXXXX)
export PGPASSFILE="$scratch/empty"
touch "$PGPASSFILE"
export PGPORT="${1:?loopback test port}" PGHOST="$scratch" PGUSER=fixture PGDATABASE=zoe_fresh_mail_test
cleanup_first_tenant(){
 if [[ -n "${redis_pid:-}" ]]; then kill "$redis_pid" 2>/dev/null || true; wait "$redis_pid" || true; fi
 if [[ -f "$scratch/db/postmaster.pid" ]]; then pg_ctl -D "$scratch/db" -w -m fast stop >/dev/null; fi
 [[ "$scratch" == /tmp/zoemail-first.???????? ]] && rm -rf -- "$scratch"
}
trap cleanup_first_tenant EXIT
openssl rand -hex 32 >"$scratch/pw"
initdb -U fixture -D "$scratch/db" -E UTF8 --no-locale --auth-local=trust --auth-host=scram-sha-256 --pwfile="$scratch/pw" >/dev/null
if ! pg_ctl -D "$scratch/db" -l "$scratch/server" -o "-k $scratch -h 127.0.0.1 -p $PGPORT" -w start >/dev/null; then
  echo "DISPOSABLE_POSTGRES_START_FAILED" >&2
  if [[ -f "$scratch/server" ]]; then
    cat "$scratch/server" >&2
  fi
  exit 1
fi
