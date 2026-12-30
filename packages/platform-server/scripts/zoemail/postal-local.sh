#!/usr/bin/env bash
# Dedicated local Postal lab only. No arbitrary compose arguments or volume removal.
set -euo pipefail
umask 077
cd "$(dirname "$0")"
if [[ "${1:-}" == offline-check ]]; then
 [[ -x "$ZOEMAIL_COMPOSE" && "$ZOEMAIL_COMPOSE" == /* ]]
 # Parse with an empty synthetic bind directory. Never contact a daemon.
 d=$(mktemp -d /tmp/zoemail-postal.XXXXXXXX)
 trap 'rmdir "$d"' EXIT
 ZOEMAIL_LAB="$d" bash ./postal-local.sh check
 exit
fi
if [[ "${1:-}" == prepare ]]; then
 d=$(mktemp -d /tmp/zoemail-postal.XXXXXXXX)
 mkdir "$d/config"
 openssl rand -hex 32 > "$d/password"
 openssl rand -hex 48 > "$d/root"
 openssl genrsa -out "$d/config/signing.key" 2048 2>/dev/null
 openssl rsa -in "$d/config/signing.key" -pubout -out "$d/public.pem" 2>/dev/null
 cat > "$d/grants.sql" <<'SQL'
GRANT ALL PRIVILEGES ON `postal\_%`.* TO 'postal'@'%';
SQL
 cat > "$d/config/postal.yml" <<EOF
version: 2
postal:
  web_hostname: 127.0.0.1:15550
  web_protocol: http
  smtp_hostname: postal.invalid
  smtp_relays: ["smtp://sink:1025"]
  signing_key_path: /config/signing.key
web_server:
  default_bind_address: 0.0.0.0
worker:
  default_health_server_bind_address: 0.0.0.0
smtp_server:
  default_port: 2525
  default_bind_address: 0.0.0.0
  default_health_server_bind_address: 0.0.0.0
main_db:
  host: database
  username: postal
  database: postal
  password: "$(cat "$d/password")"
message_db:
  host: database
  username: postal
  database_name_prefix: postal
  password: "$(cat "$d/password")"
dns:
  mx_records: [mx.postal.invalid]
  spf_include: spf.postal.invalid
  return_path_domain: rp.postal.invalid
  route_domain: routes.postal.invalid
  track_domain: track.postal.invalid
smtp:
  host: sink
  port: 1025
  from_address: lab@postal.invalid
rails:
  secret_key: "$(openssl rand -hex 64)"
EOF
 # The parent stays 0700. UID 999 can read the selected bind mounts.
 chmod 755 "$d/config"
 chmod 444 "$d/config/"* "$d/grants.sql" "$d/password" "$d/root"
 echo "$d"
 exit 0
fi
d=${ZOEMAIL_LAB:?Set ZOEMAIL_LAB to the private prepare output}
[[ "$d" =~ ^/tmp/zoemail-postal\.[A-Za-z0-9]{8}$ && -O "$d" && ! -L "$d" && -f "$d/config/postal.yml" ]]
client=(docker compose)
if [[ -n "${ZOEMAIL_COMPOSE:-}" ]]; then client=("$ZOEMAIL_COMPOSE"); fi
sock=${ZOEMAIL_DOCKER_SOCKET:-/var/run/docker.sock}
[[ "${1:-}" == check || ( "$sock" == /* && -S "$sock" ) ]] || { echo "Local Docker socket required" >&2; exit 1; }
project=$(basename "$d" | tr '[:upper:].' '[:lower:]-')
compose(){
 env -i HOME="$HOME" PATH="$PATH" DOCKER_HOST="unix://$sock" ZOEMAIL_LAB="$d" "${client[@]}" --env-file /dev/null -p "$project" -f postal.compose.yml "$@"
}
compose config --quiet
case "${1:-check}" in
 check) compose config --images;;
 init) compose up -d --wait database sink; compose run --rm tools postal initialize;;
 user) compose run --rm tools postal make-user;;
 start) compose up -d --wait database sink web worker smtp;;
 status) compose ps
  for port in 15550 15551; do
   curl --noproxy '*' -fsS --max-time 5 "http://127.0.0.1:$port/" >/dev/null
  done
  for port in 15552 15553; do
   curl --noproxy '*' -fsS --max-time 5 "http://127.0.0.1:$port/health" | grep -q '^OK'
  done;;
 stop) compose stop;;
 *) echo "Use prepare, check, init, user, start, status or stop" >&2;exit 2;;
esac
