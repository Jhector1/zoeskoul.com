#!/usr/bin/env bash
# Dedicated SSH transport for the independent PostgreSQL 18 cluster.
# No public PostgreSQL listener, no package/image pulls, no existing service restart.
set -Eeuo pipefail
umask 077
MODE=${1:?mode required}; shift
STAGE=''; RESUME_WEB=''; RESUME_INFRA=''
if [[ "$MODE" == --resume ]]; then
  RESUME_WEB=${1:?Web staging directory required}; RESUME_INFRA=${2:?infrastructure staging directory required}; shift 2
elif [[ "$MODE" != --configure ]]; then STAGE=${1:?stage required}; shift; fi
[[ $# == 6 ]] || { echo 'Usage: configure-private-transport.sh --configure WEB_IP WEB_HOST INFRA_IP INFRA_HOST PLATFORM_SYSTEM_ID APP_SYSTEM_ID' >&2; exit 2; }
WEB=$1; WEB_HOST=$2; INFRA=$3; INFRA_HOST=$4; PLATFORM_ID=$5; APP_ID=$6
python3 - "$WEB" "$WEB_HOST" "$INFRA" "$INFRA_HOST" "$PLATFORM_ID" "$APP_ID" <<'PYCONF'
import ipaddress,re,sys
w,wh,i,ih,p,a=sys.argv[1:]
assert str(ipaddress.IPv4Address(w))==w and str(ipaddress.IPv4Address(i))==i and w!=i
assert all(re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9.-]{0,252}',h) for h in (wh,ih)) and wh!=ih
assert all(re.fullmatch(r'[1-9][0-9]{0,19}',x) and int(x)<2**64 for x in (p,a)) and p!=a
PYCONF
TOPOLOGY="$WEB $WEB_HOST $INFRA $INFRA_HOST $PLATFORM_ID $APP_ID"
PORT=55434
ADDR=10.203.0.2
NET=zoebuild-appdb-private
BRIDGE=br-zb-appdb
CLIENT=zoebuild-db-tunnel
FORWARD=zoebuild-db-forward
BASE=/etc/zoebuild-appdb-transport
PGBASE=/etc/zoebuild-app-postgres18
TUNNEL=zoebuild-appdb-ssh
PROXY=zoebuild-appdb-bridge
D=(docker --host unix:///var/run/docker.sock)
fail(){ printf 'TRANSPORT_BLOCKED: %s\n' "$*" >&2; exit 1; }
need_root(){ [[ $EUID == 0 && $(hostname) == "$1" ]] || fail 'wrong host or user'; }
check_stage(){ [[ $1 =~ ^/home/deploy/zb-appdb-transport\.[A-Za-z0-9]+$ && -d $1 && ! -L $1 && $(stat -c %U "$1") == deploy ]] || fail 'invalid transfer directory'; }
copy_public(){ install -o deploy -g "$(id -gn deploy)" -m 0600 "$1" "$2"; }
install_exact(){ local src=$1 dst=$2; if [[ -e $dst || -L $dst ]]; then [[ ! -L $dst && -f $dst ]] && cmp -s "$src" "$dst" || fail "existing file differs: $dst"; else install -o root -g root -m 0644 "$src" "$dst"; fi; }
platform_identity(){ [[ $("${D[@]}" exec -u postgres zoeskoul-postgres17 psql -X -At -v ON_ERROR_STOP=1 -d postgres -c 'SELECT system_identifier FROM pg_control_system();') == "$PLATFORM_ID" ]] || fail 'platform database identity mismatch'; }
app_identity(){ [[ $("${D[@]}" exec -u postgres zoebuild-app-postgres18 psql -X -At -v ON_ERROR_STOP=1 -d postgres -c 'SELECT system_identifier FROM pg_control_system();') == "$APP_ID" ]] || fail 'application database identity mismatch'; }
case $MODE in
--web-prepare)
  need_root "$WEB_HOST"; stage=$STAGE; check_stage "$stage"; platform_identity
  for cmd in openssl ssh ssh-keygen python3 ip ss docker systemctl systemd-analyze; do command -v "$cmd" >/dev/null || fail "missing $cmd"; done
  [[ -x /usr/lib/systemd/systemd-socket-proxyd ]] || fail 'missing socket proxy'
  if [[ ! -d $BASE ]]; then
    ! id "$CLIENT" >/dev/null 2>&1 || fail 'unrecognized tunnel account exists'
    useradd --system --user-group --home-dir /var/lib/zoebuild-db-tunnel --shell /usr/sbin/nologin "$CLIENT"
    install -d -o root -g "$CLIENT" -m 0750 "$BASE"
    ssh-keygen -q -t ed25519 -N '' -C zoebuild-appdb-web -f "$BASE/client-key"
    chown "$CLIENT:$CLIENT" "$BASE/client-key"; chmod 0600 "$BASE/client-key"
    openssl req -new -x509 -newkey rsa:3072 -nodes -days 7 -sha256 -subj '/CN=ZoeBuild DB transport credential transfer' -keyout "$BASE/transfer.key" -out "$BASE/transfer.crt" >/dev/null 2>&1
  fi
  [[ ! -L $BASE && $(stat -c '%U:%G:%a' "$BASE") == "root:$CLIENT:750" ]] || fail 'unexpected transport directory'
  [[ $(stat -c '%U:%a' "$BASE/client-key") == "$CLIENT:600" ]] || fail 'unexpected tunnel key permissions'
  [[ $(stat -c '%U:%a' "$BASE/transfer.key") == root:600 ]] || fail 'unexpected credential transfer key permissions'
  openssl x509 -in "$BASE/transfer.crt" -checkend 3600 -noout >/dev/null || fail 'transfer certificate expired'
  copy_public "$BASE/client-key.pub" "$stage/client.pub"
  copy_public "$BASE/transfer.crt" "$stage/transfer.crt"
  echo WEB_TRANSPORT_IDENTITY=PASS
  ;;
--infra-authorize)
  need_root "$INFRA_HOST"; stage=$STAGE; check_stage "$stage"; app_identity
  [[ $("${D[@]}" inspect zoebuild-app-postgres18 --format '{{json .HostConfig.PortBindings}}') == '{"5432/tcp":[{"HostIp":"127.0.0.1","HostPort":"55434"}]}' ]] || fail 'application PostgreSQL port is not exact loopback binding'
  [[ -f $PGBASE/authority/local-admin.env && ! -L $PGBASE/authority/local-admin.env && $(stat -c '%U:%a' "$PGBASE/authority/local-admin.env") == root:600 ]] || fail 'missing protected application credentials'
  ssh-keygen -l -f "$stage/client.pub" >/dev/null
  read -r kt kb _ < "$stage/client.pub"
  [[ $kt == ssh-ed25519 && $kb =~ ^[A-Za-z0-9+/=]+$ ]] || fail 'invalid client key'
  openssl x509 -in "$stage/transfer.crt" -checkend 3600 -noout >/dev/null
  # Dedicated account has no usable shell or known password. Public key is root-managed.
  if ! id "$FORWARD" >/dev/null 2>&1; then
    useradd --system --user-group --home-dir /var/lib/zoebuild-db-forward --shell /usr/sbin/nologin "$FORWARD"
    # Avoid OpenSSH locked-account rejection, while disabling password authentication below.
    usermod -p "$(openssl passwd -6 "$(openssl rand -hex 48)")" "$FORWARD"
  fi
  [[ $(getent passwd "$FORWARD" | cut -d: -f6-7) == /var/lib/zoebuild-db-forward:/usr/sbin/nologin ]] || fail 'unexpected forwarding account'
  home=/var/lib/zoebuild-db-forward
  install -d -o root -g root -m 0755 "$home" "$home/.ssh"
  auth=$(mktemp); cfg=$(mktemp); block=$(mktemp); trap 'rm -f "$auth" "$cfg" "$block"' EXIT
  printf 'from="%s",restrict,port-forwarding,permitopen="127.0.0.1:%s",command="/bin/false" %s %s zoebuild-appdb-web\n' "$WEB" "$PORT" "$kt" "$kb" > "$auth"
  install_exact "$auth" "$home/.ssh/authorized_keys"
  cat > "$block" <<EOF
# BEGIN ZOEBUILD APPDB FORWARD (managed)
Match User $FORWARD
    AuthenticationMethods publickey
    PasswordAuthentication no
    KbdInteractiveAuthentication no
    AllowTcpForwarding local
    PermitOpen 127.0.0.1:$PORT
    PermitListen none
    AllowStreamLocalForwarding no
    AllowAgentForwarding no
    X11Forwarding no
    PermitTTY no
    PermitTunnel no
    GatewayPorts no
    MaxSessions 0
    ForceCommand /bin/false
    AuthorizedKeysFile $home/.ssh/authorized_keys
# END ZOEBUILD APPDB FORWARD (managed)
EOF
  sc=/etc/ssh/sshd_config
  [[ -f $sc && ! -L $sc ]] || fail 'unexpected sshd config'
  if grep -q '^# BEGIN ZOEBUILD APPDB FORWARD (managed)$' "$sc"; then
    sed -n '/^# BEGIN ZOEBUILD APPDB FORWARD (managed)$/,/^# END ZOEBUILD APPDB FORWARD (managed)$/p' "$sc" | cmp -s - "$block" || fail 'existing forwarding policy differs'
    cp "$sc" "$cfg"
  else
    { cat "$sc"; printf '\n'; cat "$block"; } > "$cfg"
  fi
  /usr/sbin/sshd -t -f "$cfg"
  effective=$(/usr/sbin/sshd -T -f "$cfg" -C "user=$FORWARD,host=$WEB_HOST,addr=$WEB")
  for line in 'authenticationmethods publickey' 'passwordauthentication no' 'kbdinteractiveauthentication no' 'allowtcpforwarding local' "permitopen 127.0.0.1:$PORT" 'permitlisten none' 'allowstreamlocalforwarding no' 'maxsessions 0' 'forcecommand /bin/false'; do
    grep -Fxq "$line" <<< "$effective" || fail "effective SSH policy differs: $line"
  done
  if ! cmp -s "$cfg" "$sc"; then
    save="$sc.zoebuild-before-$(date +%Y%m%d%H%M%S)"
    cp -a "$sc" "$save"
    install -o root -g root -m "$(stat -c %a "$sc")" "$cfg" "$sc"
    if ! /usr/sbin/sshd -t || ! systemctl reload ssh.service; then
      cp -a "$save" "$sc"; /usr/sbin/sshd -t && systemctl reload ssh.service
      fail 'SSH policy reload failed; original configuration restored'
    fi
  fi
  # The root-only password and CA are encrypted for the Web server before transfer.
  sealed=$(mktemp); openssl cms -encrypt -binary -aes-256-gcm -outform DER -in "$PGBASE/authority/local-admin.env" -out "$sealed" "$stage/transfer.crt"
  copy_public "$sealed" "$stage/admin.der"; rm -f "$sealed"
  echo INFRA_RESTRICTED_SSH_POLICY=PASS
  echo ENCRYPTED_CREDENTIAL_HANDOFF=PASS
  ;;
--web-finish)
  need_root "$WEB_HOST"; stage=$STAGE; check_stage "$stage"; platform_identity
  running_before=$("${D[@]}" ps --no-trunc --format '{{.ID}} {{.Names}}' | sort)
  [[ -d $BASE && ! -L $BASE ]] || fail 'missing prepared transport identity'
  work=$(mktemp -d /root/zb-appdb-transport.XXXXXXXX); trap 'rm -rf -- "$work"' EXIT
  # Do not overwrite any existing credential configuration with different bytes.
  openssl cms -decrypt -binary -inform DER -in "$stage/admin.der" -recip "$BASE/transfer.crt" -inkey "$BASE/transfer.key" -out "$work/local.env"
  python3 - "$work" "$APP_ID" "$PLATFORM_ID" "$ADDR" "$PORT" <<'PY'
import base64,pathlib,re,sys,os
work=pathlib.Path(sys.argv[1]); app,platform,addr,port=sys.argv[2:]
d={}
for line in (work/'local.env').read_text().splitlines():
 k,sep,v=line.partition('='); assert sep and k not in d; d[k]=v
assert set(d)=={'ZOEBUILD_APP_DB_ADMIN_HOST','ZOEBUILD_APP_DB_ADMIN_PORT','ZOEBUILD_APP_DB_ADMIN_USER','ZOEBUILD_APP_DB_ADMIN_PASSWORD','ZOEBUILD_APP_DB_ADMIN_CA_B64','ZOEBUILD_APP_DB_SYSTEM_ID','ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID'}
assert d['ZOEBUILD_APP_DB_ADMIN_HOST']=='127.0.0.1' and d['ZOEBUILD_APP_DB_ADMIN_PORT']==port and d['ZOEBUILD_APP_DB_ADMIN_USER']=='postgres'
assert d['ZOEBUILD_APP_DB_SYSTEM_ID']==app and d['ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID']==platform and app!=platform
assert re.fullmatch(r'[a-f0-9]{64}',d['ZOEBUILD_APP_DB_ADMIN_PASSWORD'])
ca=base64.b64decode(d['ZOEBUILD_APP_DB_ADMIN_CA_B64'],validate=True); assert ca.startswith(b'-----BEGIN CERTIFICATE-----')
d['ZOEBUILD_APP_DB_ADMIN_HOST']=addr
(work/'web.env').write_text(''.join(k+'='+v+'\n' for k,v in d.items()))
(work/'ca.crt').write_bytes(ca)
(work/'pgpass').write_text(f"{addr}:{port}:postgres:postgres:{d['ZOEBUILD_APP_DB_ADMIN_PASSWORD']}\n")
for f in ('local.env','web.env','pgpass','ca.crt'): os.chmod(work/f,0o600)
PY
  openssl x509 -in "$work/ca.crt" -noout -checkend 0 >/dev/null
  # Pin only the host keys that were already trusted on the operator Mac.
  python3 - "$stage/infra.known_hosts" "$INFRA" <<'PY'
import pathlib,sys,re
lines=pathlib.Path(sys.argv[1]).read_text().splitlines(); assert lines
for line in lines:
 p=line.split(); assert len(p)==3 and p[0]==sys.argv[2] and p[1] in ('ssh-ed25519','ssh-rsa','ecdsa-sha2-nistp256','ecdsa-sha2-nistp384','ecdsa-sha2-nistp521') and re.fullmatch(r'[A-Za-z0-9+/=]+',p[2])
PY
  if [[ -e $BASE/known_hosts ]]; then cmp -s "$stage/infra.known_hosts" "$BASE/known_hosts" || fail 'pinned host keys differ'; else install -o root -g "$CLIENT" -m 0640 "$stage/infra.known_hosts" "$BASE/known_hosts"; fi
  # Reserve a new, internal Docker bridge only; never attach existing containers.
  if ! "${D[@]}" network inspect "$NET" >/dev/null 2>&1; then
    ip -j -4 route show | python3 -c 'import ipaddress,json,sys; n=ipaddress.ip_network("10.203.0.0/28"); assert not any(ipaddress.ip_network(r["dst"],strict=False).overlaps(n) for r in json.load(sys.stdin) if r.get("dst") not in (None,"default")), "private subnet overlaps existing route"'
    [[ -z $(ss -H -ltn | awk '$4 ~ /:55434$/') ]] || fail 'database transport port already occupied'
    "${D[@]}" network create --driver bridge --internal --subnet 10.203.0.0/28 --gateway "$ADDR" --opt "com.docker.network.bridge.name=$BRIDGE" --label com.zoebuild.network=appdb-transport "$NET" >/dev/null
  fi
  "${D[@]}" network inspect "$NET" --format '{{json .}}' | python3 -c 'import json,sys; d=json.load(sys.stdin); assert d["Internal"] and d["Driver"]=="bridge" and d["Options"]["com.docker.network.bridge.name"]=="br-zb-appdb" and d["Labels"]["com.zoebuild.network"]=="appdb-transport"; c=d["IPAM"]["Config"]; assert len(c)==1 and c[0]["Subnet"]=="10.203.0.0/28" and c[0]["Gateway"]=="10.203.0.2"'
  ip -4 address show dev "$BRIDGE" | grep -Fq "$ADDR/28"
  cat > "$work/$TUNNEL.service" <<EOF
[Unit]
Description=ZoeBuild restricted SSH transport to independent application PostgreSQL
Wants=network-online.target
After=network-online.target
StartLimitIntervalSec=0
[Service]
User=$CLIENT
Group=$CLIENT
ExecStart=/usr/bin/ssh -F /dev/null -NT -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=$BASE/known_hosts -o GlobalKnownHostsFile=/dev/null -o UpdateHostKeys=no -o ExitOnForwardFailure=yes -o ServerAliveInterval=15 -o ServerAliveCountMax=3 -o ConnectTimeout=10 -i $BASE/client-key -L 127.0.0.1:$PORT:127.0.0.1:$PORT $FORWARD@$INFRA
Restart=always
RestartSec=3s
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6
[Install]
WantedBy=multi-user.target
EOF
  cat > "$work/$PROXY.socket" <<EOF
[Unit]
Description=ZoeBuild database transport on dedicated internal Docker bridge
DefaultDependencies=no
Requires=docker.service $TUNNEL.service
After=docker.service $TUNNEL.service
Before=shutdown.target
Conflicts=shutdown.target
[Socket]
ListenStream=$ADDR:$PORT
BindToDevice=$BRIDGE
Accept=no
[Install]
WantedBy=multi-user.target
EOF
  cat > "$work/$PROXY.service" <<EOF
[Unit]
Description=ZoeBuild internal Docker bridge database proxy
Requires=$TUNNEL.service
After=$TUNNEL.service
[Service]
User=$CLIENT
Group=$CLIENT
ExecStart=/usr/lib/systemd/systemd-socket-proxyd 127.0.0.1:$PORT
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
RestrictAddressFamilies=AF_UNIX AF_INET
EOF
  systemd-analyze verify "$work/$TUNNEL.service" "$work/$PROXY.socket" "$work/$PROXY.service"
  for f in "$TUNNEL.service" "$PROXY.socket" "$PROXY.service"; do install_exact "$work/$f" "/etc/systemd/system/$f"; done
  systemctl daemon-reload
  systemctl enable --now "$TUNNEL.service" "$PROXY.socket"
  # Reuse the installed platform Postgres image's psql client; no platform database or volume mounted.
  image=$("${D[@]}" inspect zoeskoul-postgres17 --format '{{.Image}}')
  result=''
  for i in $(seq 1 12); do
    if result=$("${D[@]}" run --rm --pull never --network "$NET" --user 0:0 --read-only --cap-drop ALL --security-opt no-new-privileges --memory 128m --pids-limit 32 --mount "type=bind,source=$work/ca.crt,target=/run/zb-ca.crt,readonly" --mount "type=bind,source=$work/pgpass,target=/run/zb-pgpass,readonly" -e PGSSLMODE=verify-full -e PGSSLROOTCERT=/run/zb-ca.crt -e PGPASSFILE=/run/zb-pgpass -e PGCONNECT_TIMEOUT=4 --entrypoint psql "$image" -X -At -v ON_ERROR_STOP=1 -h "$ADDR" -p "$PORT" -U postgres -d postgres -c 'SELECT current_setting('\''server_version_num'\''),system_identifier,NOT pg_is_in_recovery(),(SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()) FROM pg_control_system();' 2>"$work/psql.err"); then break; fi
    sleep 2
  done
  if [[ ! $result =~ ^18[0-9]{4}\|${APP_ID}\|t\|t$ ]]; then
    # psql errors can include endpoint details but not passwords. Keep credentials private.
    cat "$work/psql.err" >&2; fail 'authenticated private application database probe failed; inspect tunnel service'
  fi
  echo APP_DATABASE_AUTHENTICATED_TLS_IDENTITY=PASS
  ss -H -ltn | awk '$4 ~ /:55434$/ {print $4}' | sort | python3 -c 'import sys; assert set(sys.stdin.read().splitlines()) in ({"127.0.0.1:55434","10.203.0.2:55434"},{"127.0.0.1:55434","10.203.0.2%br-zb-appdb:55434"})'
  echo DATABASE_LISTENERS_PRIVATE_ONLY=PASS
  # A different Docker bridge must not be able to use the bridge-bound listener.
  negative=$("${D[@]}" run --rm --pull never --network bridge --user 65534:65534 --read-only --cap-drop ALL --security-opt no-new-privileges --memory 64m --pids-limit 16 --entrypoint bash "$image" -c 'command -v timeout >/dev/null || exit 2; if timeout 3 bash -c "exec 3<>/dev/tcp/10.203.0.2/55434" 2>/dev/null; then echo REACHED; else echo DENIED; fi')
  [[ $negative == DENIED ]] || fail 'other Docker bridge reached private database endpoint'
  echo OTHER_DOCKER_BRIDGE_DENIED=PASS
  systemctl is-active --quiet "$TUNNEL.service"; systemctl is-active --quiet "$PROXY.socket"
  # Root-only staged environment for the final reviewed Compose deployment. No running service changes.
  install -d -o root -g root -m 0700 /opt/zoeskoul/secrets/zoebuild-appdb
  target=/opt/zoeskoul/secrets/zoebuild-appdb/application.env
  if [[ -e $target || -L $target ]]; then [[ ! -L $target && $(stat -c '%U:%a' "$target") == root:600 ]] && cmp -s "$work/web.env" "$target" || fail 'existing application configuration differs'; else install -o root -g root -m 0600 "$work/web.env" "$target"; fi
  platform_identity
  [[ $("${D[@]}" ps --no-trunc --format '{{.ID}} {{.Names}}' | sort) == "$running_before" ]] || fail 'running service inventory changed during transport installation'
  echo EXISTING_WEB_CONTAINERS_UNCHANGED=PASS
  echo PLATFORM_DATABASE_IDENTITY_UNCHANGED=PASS
  echo "APP_DB_ENV_FILE=$target"
  echo "APP_DB_DOCKER_NETWORK=$NET"
  echo PRODUCTION_INTER_SERVER_DATABASE_TRANSPORT=PASS
  ;;
--configure|--resume)
  # Mac orchestrator: only encrypted credentials, public keys/certificates cross staging directories.
  [[ $(uname -s) == Darwin ]] || fail 'run --configure on operator Mac'
  self=$(cd "$(dirname "$0")" && pwd)/$(basename "$0")
  localwork=$(mktemp -d "${TMPDIR:-/tmp}/zb-appdb-transport.XXXXXXXX")
  trap 'rm -rf -- "$localwork"' EXIT
  kh="$HOME/.ssh/known_hosts"
  [[ -f $kh ]] || fail 'missing existing trusted SSH known_hosts'
  ssh-keygen -F "$INFRA" -f "$kh" | awk -v h="$INFRA" '$1 !~ /^#/ && $1 !~ /^@/ && $2 ~ /^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(256|384|521))$/ {print h, $2, $3}' | sort -u > "$localwork/infra.known_hosts"
  [[ -s $localwork/infra.known_hosts ]] || fail 'no pinned infrastructure host key; do not use ssh-keyscan as trust'
  opts=(-o StrictHostKeyChecking=yes -o "UserKnownHostsFile=$kh" -o GlobalKnownHostsFile=/dev/null)
  sha=$(shasum -a 256 "$self" | awk '{print $1}')
  # Check the actual inter-server TCP route before sending credentials or allocating staging.
  ssh -T "${opts[@]}" "deploy@$WEB" "test \"\$(hostname)\" = '$WEB_HOST' && timeout 6 bash -c 'exec 3<>/dev/tcp/$INFRA/22'" </dev/null || fail 'Web cannot reach infrastructure TCP/22; review source-restricted host/provider firewall and outbound routing'
  echo INTER_SERVER_SSH_TCP_PREFLIGHT=PASS
  if [[ $MODE == --resume ]]; then
    w=$RESUME_WEB; i=$RESUME_INFRA
    for p in "$w" "$i"; do [[ $p =~ ^/home/deploy/zb-appdb-transport\.[A-Za-z0-9]+$ ]] || fail 'invalid resume staging directory'; done
    ssh -T "${opts[@]}" "deploy@$WEB" "test -d '$w' && test ! -L '$w' && test -s '$w/admin.der' && test -s '$w/infra.known_hosts'" </dev/null
    ssh -T "${opts[@]}" "deploy@$INFRA" "test \"\$(hostname)\" = '$INFRA_HOST' && test -d '$i' && test ! -L '$i' && test -s '$i/admin.der'" </dev/null
    scp "${opts[@]}" "$self" "deploy@$WEB:$w/resume.sh" </dev/null
    ssh -tt "${opts[@]}" "deploy@$WEB" "set -eu; printf '%s  %s\n' '$sha' '$w/resume.sh' | sha256sum -c -; sudo bash '$w/resume.sh' --web-finish '$w' $TOPOLOGY" </dev/tty
    ssh -T "${opts[@]}" "deploy@$WEB" "rm -f '$w/resume.sh' '$w/install.sh' '$w/client.pub' '$w/transfer.crt' '$w/admin.der' '$w/infra.known_hosts'; rmdir '$w'" </dev/null
    ssh -T "${opts[@]}" "deploy@$INFRA" "rm -f '$i/install.sh' '$i/client.pub' '$i/transfer.crt' '$i/admin.der'; rmdir '$i'" </dev/null
    echo PRODUCTION_APPDB_TRANSPORT_INSTALL=PASS
    exit 0
  fi
  w=$(ssh -T "${opts[@]}" "deploy@$WEB" "test \"\$(hostname)\" = '$WEB_HOST' && umask 077 && mktemp -d \"\$HOME/zb-appdb-transport.XXXXXXXX\"" </dev/null)
  i=$(ssh -T "${opts[@]}" "deploy@$INFRA" "test \"\$(hostname)\" = '$INFRA_HOST' && umask 077 && mktemp -d \"\$HOME/zb-appdb-transport.XXXXXXXX\"" </dev/null)
  for p in "$w" "$i"; do [[ $p =~ ^/home/deploy/zb-appdb-transport\.[A-Za-z0-9]+$ ]] || fail 'unexpected remote staging directory'; done
  echo "WEB_STAGING=$w"; echo "INFRA_STAGING=$i"
  scp "${opts[@]}" "$self" "deploy@$WEB:$w/install.sh" </dev/null
  scp "${opts[@]}" "$self" "deploy@$INFRA:$i/install.sh" </dev/null
  ssh -tt "${opts[@]}" "deploy@$WEB" "set -eu; printf '%s  %s\n' '$sha' '$w/install.sh' | sha256sum -c -; sudo bash '$w/install.sh' --web-prepare '$w' $TOPOLOGY" </dev/tty
  scp "${opts[@]}" "deploy@$WEB:$w/client.pub" "deploy@$WEB:$w/transfer.crt" "$localwork/" </dev/null
  scp "${opts[@]}" "$localwork/client.pub" "$localwork/transfer.crt" "deploy@$INFRA:$i/" </dev/null
  ssh -tt "${opts[@]}" "deploy@$INFRA" "set -eu; printf '%s  %s\n' '$sha' '$i/install.sh' | sha256sum -c -; sudo bash '$i/install.sh' --infra-authorize '$i' $TOPOLOGY" </dev/tty
  scp "${opts[@]}" "deploy@$INFRA:$i/admin.der" "$localwork/admin.der" </dev/null
  scp "${opts[@]}" "$localwork/admin.der" "$localwork/infra.known_hosts" "deploy@$WEB:$w/" </dev/null
  ssh -tt "${opts[@]}" "deploy@$WEB" "set -eu; printf '%s  %s\n' '$sha' '$w/install.sh' | sha256sum -c -; sudo bash '$w/install.sh' --web-finish '$w' $TOPOLOGY" </dev/tty
  ssh -T "${opts[@]}" "deploy@$WEB" "rm -f '$w/install.sh' '$w/client.pub' '$w/transfer.crt' '$w/admin.der' '$w/infra.known_hosts'; rmdir '$w'" </dev/null
  ssh -T "${opts[@]}" "deploy@$INFRA" "rm -f '$i/install.sh' '$i/client.pub' '$i/transfer.crt' '$i/admin.der'; rmdir '$i'" </dev/null
  echo PRODUCTION_APPDB_TRANSPORT_INSTALL=PASS
  ;;
*) fail 'usage: bash script --configure';;
esac
