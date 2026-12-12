#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
# New independent application cluster only. Run as root on zoe-infra2.
[[ ${1:-} == --install-new-cluster && $# == 3 ]] || { echo 'Usage: sudo bash install-app-postgres.sh --install-new-cluster EXPECTED_HOST PLATFORM_SYSTEM_ID' >&2; exit 2; }
EXPECTED_HOST=$2
PLATFORM_ID=$3
[[ $EXPECTED_HOST =~ ^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$ && $PLATFORM_ID =~ ^[1-9][0-9]{0,19}$ ]]
[[ $EUID == 0 && $(hostname) == "$EXPECTED_HOST" ]]
D=(docker --host unix:///var/run/docker.sock)
NAME=zoebuild-app-postgres18
VOL=zoebuild-app-postgres18-data
NET=zoebuild-app-postgres18-private
BASE=/etc/zoebuild-app-postgres18
UNIT=zoebuild-hosting-prod-postgres
FRONT_DIR=/home/zoebuild-publish/.zb-db-upstream
FRONT=$FRONT_DIR/postgres.sock
PORT=55434
PUBLISH_UID=$(id -u zoebuild-publish)
PUBLISH_GID=$(id -g zoebuild-publish)
[[ $PUBLISH_UID != 0 && $PUBLISH_GID != 0 && $PUBLISH_UID != "$(id -u zoebuild-exec)" ]]
[[ -S /run/user/$PUBLISH_UID/docker.sock ]]
for cmd in docker openssl python3 systemctl systemd-analyze runuser flock ss; do command -v "$cmd" >/dev/null; done
[[ -x /usr/lib/systemd/systemd-socket-proxyd ]]
systemctl is-active --quiet zoebuild-committed-gateway.service
exec 9>/run/lock/zoebuild-app-postgres18-install.lock
flock -n 9
trap 'rc=$?; if ((rc)); then echo "APP_POSTGRES_INSTALL_INCOMPLETE: retain all created resources; do not rerun or delete blindly (exit=$rc)" >&2; fi' EXIT
# Refuse an existing or partial installation, never reuse an unknown database volume.
for p in "$BASE" "$FRONT_DIR" "/etc/systemd/system/$UNIT.socket" "/etc/systemd/system/$UNIT.service"; do
  [[ ! -e $p && ! -L $p ]] || { echo "EXISTING_PATH_REVIEW_REQUIRED=$p"; exit 1; }
done
if "${D[@]}" container inspect "$NAME" >/dev/null 2>&1 || "${D[@]}" volume inspect "$VOL" >/dev/null 2>&1 || "${D[@]}" network inspect "$NET" >/dev/null 2>&1; then
  echo EXISTING_DATABASE_RESOURCE_REVIEW_REQUIRED; exit 1
fi
[[ -z $(ss -H -ltn | awk '$4 ~ /:55434$/') ]]
# Require current engine with localhost-only published port isolation.
ver=$("${D[@]}" version --format '{{.Server.Version}}')
[[ ${ver%%.*} =~ ^[0-9]+$ && ${ver%%.*} -ge 28 ]]
RUNNER_BEFORE=$("${D[@]}" inspect --format '{{.Id}} {{.Image}} {{.State.StartedAt}} {{.State.Running}}' zoebuild-runner-runner-1)
JUDGE_BEFORE=$("${D[@]}" inspect --format '{{.Id}} {{.Image}} {{.State.StartedAt}} {{.State.Running}}' zoeskoul-learning-judge0-db-1)
[[ $RUNNER_BEFORE == *' true' && $JUDGE_BEFORE == *' true' ]]
echo '=== DOWNLOAD OFFICIAL POSTGRESQL 18 IMAGE ==='
IMAGE=postgres@sha256:e742a2668255221388004f3a42b6150a2103f5054ab3a4a93ae9e4f01e551c35
"${D[@]}" image inspect "$IMAGE" >/dev/null 2>&1 || "${D[@]}" pull --platform linux/amd64 "$IMAGE" </dev/null
[[ $IMAGE =~ ^(docker.io/library/)?postgres@sha256:[a-f0-9]{64}$ ]]
[[ $("${D[@]}" image inspect "$IMAGE" --format '{{.Os}}/{{.Architecture}}') == linux/amd64 ]]
# Image's OS account is checked, not assumed. No application data mounted.
read -r PG_UID PG_GID < <("${D[@]}" run --rm --pull never --network none --read-only --entrypoint sh "$IMAGE" -c 'printf "%s %s\n" "$(id -u postgres)" "$(id -g postgres)"')
[[ $PG_UID =~ ^[0-9]+$ && $PG_GID =~ ^[0-9]+$ && $PG_UID != 0 && $PG_GID != 0 ]]
echo "APP_POSTGRES_IMAGE=$IMAGE"
install -d -m 0700 "$BASE" "$BASE/authority"
install -d -m 0755 "$BASE/tls" "$BASE/init"
# Keep CA signing key and administrator password off stdout and out of Git.
openssl rand -hex 32 > "$BASE/authority/admin-password"
chown "$PG_UID:$PG_GID" "$BASE/authority/admin-password"
chmod 0600 "$BASE/authority/admin-password"
openssl req -new -x509 -newkey rsa:3072 -nodes -sha256 -days 3650 \
  -subj '/CN=ZoeBuild Independent Application DB CA' \
  -addext 'basicConstraints=critical,CA:TRUE' \
  -addext 'keyUsage=critical,keyCertSign,cRLSign' \
  -keyout "$BASE/authority/ca.key" -out "$BASE/tls/ca.crt" >/dev/null 2>&1
openssl req -new -newkey rsa:3072 -nodes -sha256 \
  -subj '/CN=ZoeBuild Independent Application DB' \
  -keyout "$BASE/tls/server.key" -out "$BASE/authority/server.csr" >/dev/null 2>&1
# 10.203.0.2 is a reserved proposed private inter-server address, not yet bound.
cat > "$BASE/authority/server.ext" <<'EOF'
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=IP:127.0.0.1,IP:10.203.0.2
EOF
openssl x509 -req -in "$BASE/authority/server.csr" \
  -CA "$BASE/tls/ca.crt" -CAkey "$BASE/authority/ca.key" -CAcreateserial \
  -out "$BASE/tls/server.crt" -days 365 -sha256 -extfile "$BASE/authority/server.ext" >/dev/null 2>&1
chown "$PG_UID:$PG_GID" "$BASE/tls/server.key"
chmod 0600 "$BASE/tls/server.key"
chmod 0644 "$BASE/tls/ca.crt" "$BASE/tls/server.crt"
openssl verify -CAfile "$BASE/tls/ca.crt" -verify_ip 127.0.0.1 "$BASE/tls/server.crt"
cat > "$BASE/tls/pg_hba.conf" <<'EOF'
local all postgres peer
local all all reject
hostnossl all all all reject
hostssl all all all scram-sha-256
EOF
chmod 0644 "$BASE/tls/pg_hba.conf"
cat > "$BASE/init/01-independent-cluster.sql" <<'EOF'
REVOKE ALL ON DATABASE postgres, template0, template1 FROM PUBLIC;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
EOF
chmod 0644 "$BASE/init/01-independent-cluster.sql"
printf '%s\n' "$IMAGE" > "$BASE/image.ref"
"${D[@]}" volume create --label com.zoebuild.cluster=independent-applications "$VOL" >/dev/null
"${D[@]}" network create --driver bridge --label com.zoebuild.cluster=independent-applications "$NET" >/dev/null
printf '\n=== START NEW APPLICATION CLUSTER ===\n'
"${D[@]}" run -d --pull never --name "$NAME" --label com.zoebuild.cluster=independent-applications \
  --network "$NET" --publish "127.0.0.1:$PORT:5432" \
  --restart unless-stopped --memory 1024m --memory-swap 1024m --cpus 1.5 --pids-limit 160 --shm-size 128m \
  --log-driver local --log-opt max-size=10m --log-opt max-file=3 \
  --mount "type=volume,source=$VOL,target=/var/lib/postgresql" \
  --mount "type=bind,source=$BASE/tls,target=/etc/zoebuild-pg,readonly" \
  --mount "type=bind,source=$BASE/authority/admin-password,target=/run/secrets/zoebuild-pg-admin,readonly" \
  --mount "type=bind,source=$BASE/init,target=/docker-entrypoint-initdb.d,readonly" \
  -e POSTGRES_USER=postgres -e POSTGRES_DB=postgres \
  -e POSTGRES_PASSWORD_FILE=/run/secrets/zoebuild-pg-admin \
  -e 'POSTGRES_INITDB_ARGS=--auth-local=peer --auth-host=scram-sha-256 --data-checksums' \
  "$IMAGE" -c ssl=on -c ssl_cert_file=/etc/zoebuild-pg/server.crt \
  -c ssl_key_file=/etc/zoebuild-pg/server.key -c ssl_min_protocol_version=TLSv1.2 \
  -c hba_file=/etc/zoebuild-pg/pg_hba.conf -c listen_addresses='*' \
  -c password_encryption=scram-sha-256 -c shared_buffers=128MB -c max_connections=60 >/dev/null
ready=no
for i in $(seq 1 90); do
  if "${D[@]}" exec -u postgres "$NAME" pg_isready -h 127.0.0.1 -p 5432 -U postgres -d postgres >/dev/null 2>&1; then ready=yes; break; fi
  sleep 1
done
[[ $ready == yes ]]
# Read-only authenticated check via TLS, with the administrator password never
# appearing in command-line arguments or output. Verify own cluster and ACLs.
RESULT=$("${D[@]}" exec -u postgres "$NAME" sh -ec '
  export PGPASSWORD="$(cat /run/secrets/zoebuild-pg-admin)"
  export PGSSLMODE=verify-full PGSSLROOTCERT=/etc/zoebuild-pg/ca.crt
  exec psql -X -At -v ON_ERROR_STOP=1 -h 127.0.0.1 -U postgres -d postgres -c "SELECT current_setting('\''server_version_num'\''), system_identifier::text, NOT pg_is_in_recovery(), (SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()), NOT EXISTS(SELECT 1 FROM pg_database d,LATERAL aclexplode(COALESCE(d.datacl,acldefault('\''d'\'',d.datdba))) a WHERE d.datallowconn AND a.grantee=0 AND a.privilege_type='\''CONNECT'\'') FROM pg_control_system();"
')
IFS='|' read -r VERSION SID WRITABLE TLS SAFE_ACL <<< "$RESULT"
[[ $VERSION =~ ^18[0-9]{4}$ && $SID =~ ^[0-9]{1,20}$ && $SID != "$PLATFORM_ID" && $WRITABLE == t && $TLS == t && $SAFE_ACL == t ]]
"${D[@]}" inspect "$NAME" --format '{{json .HostConfig.PortBindings}}' | python3 -c 'import json,sys; assert json.load(sys.stdin)=={"5432/tcp":[{"HostIp":"127.0.0.1","HostPort":"55434"}]}'
echo "APP_POSTGRES_VERSION_NUM=$VERSION"
echo "APP_POSTGRES_SYSTEM_ID=$SID"
echo 'APP_POSTGRES_AUTHENTICATED_TLS_AND_PUBLIC_ACL=PASS'
# Stage server-only configuration. Host is loopback for THIS host; do not copy
# unchanged to the Web worker. The inter-server endpoint must be accepted first.
{
  printf 'ZOEBUILD_APP_DB_ADMIN_HOST=127.0.0.1\nZOEBUILD_APP_DB_ADMIN_PORT=%s\nZOEBUILD_APP_DB_ADMIN_USER=postgres\n' "$PORT"
  printf 'ZOEBUILD_APP_DB_ADMIN_PASSWORD='; cat "$BASE/authority/admin-password"
  printf 'ZOEBUILD_APP_DB_ADMIN_CA_B64='; base64 -w0 "$BASE/tls/ca.crt"; printf '\n'
  printf 'ZOEBUILD_APP_DB_SYSTEM_ID=%s\nZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID=%s\n' "$SID" "$PLATFORM_ID"
} > "$BASE/authority/local-admin.env"
chmod 0600 "$BASE/authority/local-admin.env"
# Hosting account receives only a private upstream socket, not admin credentials.
install -d -o "$PUBLISH_UID" -g "$PUBLISH_GID" -m 0700 "$FRONT_DIR"
cat > "$BASE/$UNIT.socket" <<EOF
[Unit]
Description=ZoeBuild production application PostgreSQL private upstream
[Socket]
ListenStream=$FRONT
SocketUser=$PUBLISH_UID
SocketGroup=$PUBLISH_GID
SocketMode=0600
DirectoryMode=0700
RemoveOnStop=yes
Accept=no
[Install]
WantedBy=sockets.target
EOF
cat > "$BASE/$UNIT.service" <<EOF
[Unit]
Description=ZoeBuild private PostgreSQL socket proxy
[Service]
User=zoebuild-publish
Group=zoebuild-publish
ExecStart=/usr/lib/systemd/systemd-socket-proxyd 127.0.0.1:$PORT
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=read-only
PrivateTmp=yes
RestrictAddressFamilies=AF_UNIX AF_INET
EOF
systemd-analyze verify "$BASE/$UNIT.socket" "$BASE/$UNIT.service"
install -m 0644 "$BASE/$UNIT.socket" "/etc/systemd/system/$UNIT.socket"
install -m 0644 "$BASE/$UNIT.service" "/etc/systemd/system/$UNIT.service"
systemctl daemon-reload
systemctl enable --now "$UNIT.socket"
[[ -S $FRONT && ! -L $FRONT && $(stat -c '%u:%g:%a' "$FRONT") == "$PUBLISH_UID:$PUBLISH_GID:600" ]]
# Verify upstream certificate identity through the exact installed socket.
runuser -u zoebuild-publish -- python3 -c '
import socket, ssl, struct, sys
ctx=ssl.create_default_context(cadata=sys.stdin.read())
with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s:
    s.settimeout(8)
    s.connect(sys.argv[1])
    s.sendall(struct.pack("!II", 8, 80877103))
    assert s.recv(1)==b"S"
    with ctx.wrap_socket(s,server_hostname="127.0.0.1") as tls:
        assert tls.version() in ("TLSv1.2","TLSv1.3")
print("HOSTING_POSTGRES_VERIFIED_TLS=PASS")
' "$FRONT" < "$BASE/tls/ca.crt"
[[ $("${D[@]}" inspect --format '{{.Id}} {{.Image}} {{.State.StartedAt}} {{.State.Running}}' zoebuild-runner-runner-1) == "$RUNNER_BEFORE" ]]
[[ $("${D[@]}" inspect --format '{{.Id}} {{.Image}} {{.State.StartedAt}} {{.State.Running}}' zoeskoul-learning-judge0-db-1) == "$JUDGE_BEFORE" ]]
systemctl is-active --quiet zoebuild-committed-gateway.service
echo 'EXISTING_RUNNER_AND_JUDGE0_UNCHANGED=PASS'
echo "APP_POSTGRES_PRIVATE_CONFIG=$BASE/authority/local-admin.env"
echo 'PRODUCTION_APP_POSTGRES_LOCAL_INSTALL=PASS'
echo 'RELEASE_BLOCKER=INTER_SERVER_PRIVATE_DATABASE_TRANSPORT_NOT_READY'
