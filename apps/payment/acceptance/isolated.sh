#!/usr/bin/env bash
# Clean macOS lab only. Refuse to reuse a working directory or existing services.
set -euo pipefail
umask 077
lab=/private/tmp/zoe22c/lab
d=apps/payment/acceptance
test -f "$d/setup.sh"
[[ $(id -u) != 0 ]]
[[ $(pg_ctl --version) == *' 17.'* ]]
[[ $(initdb --version) == *' 17.'* ]]
for name in PGHOST PGHOSTADDR PGSERVICE PGPORT DATABASE_URL REDIS_URL AUTH_SECRET PAYMENT_RUNTIME LEARNOIR_STRIPE_SECRET_KEY; do
  test -z "${!name-}"
done
test -z "$(find apps/payment apps/web packages/db -maxdepth 1 -name '.env*' ! -name '*.example' -print -quit)"
mkdir -p -m 700 /private/tmp/zoe22c
mkdir -m 700 "$lab"
openssl rand -hex 32 > "$lab/pw"
initdb -D "$lab/data" -U labroot --auth=scram-sha-256 --pwfile="$lab/pw" --locale=C -E UTF8 > "$lab/init.log"
echo "host all all 127.0.0.2/32 scram-sha-256" >> "$lab/data/pg_hba.conf"
pg_ctl -D "$lab/data" -o "-c listen_addresses=127.0.0.2 -k $lab -p 5432" -l "$lab/pg.log" -w start
stop() {
  if [[ -f $lab/redis.pid ]] && [[ $(redis-cli -h 127.0.0.1 -p 16522 info server | tr -d '\r' | sed -n 's/^process_id://p') == "$(cat "$lab/redis.pid")" ]]; then
    redis-cli -h 127.0.0.1 -p 16522 shutdown nosave
  fi
  pg_ctl -D "$lab/data" -m fast -w stop
}
trap stop EXIT
redis-server --bind 127.0.0.1 --port 16522 --save '' --dir "$lab" --daemonize yes --pidfile "$lab/redis.pid" --logfile "$lab/redis.log"
bash "$d/setup.sh"
bash "$d/roles.sh"
bash "$d/custody.sh"
for app in admin accounts zoebuild payment web; do bash "$d/graph.sh" "$app"; done
bash "$d/run.sh" seed
bash "$d/run.sh" merchant
bash "$d/run.sh" vault
bash "$d/run.sh" subscription
bash "$d/run.sh" recurring
bash "$d/run.sh" offers
bash "$d/run.sh" spend
bash "$d/run.sh" private
bash "$d/run.sh" navigation
