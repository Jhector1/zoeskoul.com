#!/bin/bash
# Explicit production hosting preparation. Never deploys Web/Runner or opens public ingress.
set -Eeuo pipefail
umask 077
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
MODE=${1:-}
IMAGE=ghcr.io/jhector1/zoeskoul-publish-pilot@sha256:58a111f25958218ae93ee925b1afc7ee244fa3ab48bfcc0d3c195b534497cf4e
REV=d8396c7ebeb955f65df8e42050cb225d70600064
DOMAIN=${5:?public application domain required}
EXPECTED_HOST=${4:?infrastructure hostname required}
[[ $EXPECTED_HOST =~ ^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$ ]]
ACCOUNT=zoebuild-publish
CAPACITY=${2:-3}
PULL=${3:-}
[[ "$PULL" == --no-pull || "$PULL" == --pull-reviewed-image ]] || exit 2
[[ "$CAPACITY" =~ ^[123]$ ]] || { echo 'Capacity must be 1, 2 or 3'; exit 2; }
sha256sum -c CONTROLLER.sha256
python3 -B - "$PWD/controller" "$IMAGE" "$REV" "$DOMAIN" "$CAPACITY" "$EXPECTED_HOST" <<'PY'
import sys,ast,pathlib
code,image,rev,domain,capacity,hostname=sys.argv[1:]
for p in pathlib.Path(code).glob('*.py'):ast.parse(p.read_text(),filename=str(p))
sys.path.insert(0,code)
import production_runtime as r,production_gateway,production_hosted_control
r.parse_config(dict(hostname=hostname,image=image,revision=rev,publicDomain=domain,maxCandidates=int(capacity),projects={}))
assert production_gateway.PORT==33109
try:production_hosted_control.ssh_arguments('serve project-test')
except Exception:pass
else:raise AssertionError('SSH gateway command must remain denied')
print('HOSTING_RELEASE_SOURCE=PASS')
PY
if [[ "$MODE" == --self-test ]]; then exit 0; fi
[[ "$MODE" == --check || "$MODE" == --install || "$MODE" == --prepare ]] || { echo 'Usage: sudo bash install-hosting.sh --check|--install|--prepare CAPACITY --no-pull|--pull-reviewed-image HOSTNAME DOMAIN'; exit 2; }
[[ $EUID == 0 && $(hostname) == "$EXPECTED_HOST" ]] || { echo "Refused: expected root on $EXPECTED_HOST"; exit 1; }
for cmd in docker python3 curl ss systemctl systemd-analyze sudo; do command -v "$cmd" >/dev/null || { echo "BLOCKER=MISSING:$cmd";exit 1; };done
printf '\n=== PRODUCTION HOST CAPACITY ===\n'
nproc; free -h; df -h /; timedatectl show -p NTPSynchronized --value || true
# Read-only checks first; report all missing prerequisites instead of exiting on the first one.
BLOCKERS=0
block(){ printf 'BLOCKER=%s\n' "$1"; BLOCKERS=$((BLOCKERS+1)); }
SYSTEM_DOCKER=(docker --host unix:///var/run/docker.sock)
if ! "${SYSTEM_DOCKER[@]}" inspect zoebuild-runner-runner-1 --format '{{.Id}} {{.Image}} {{.State.StartedAt}} {{.State.Running}}'; then block EXISTING_RUNNER_IDENTITY; fi
# Before any change, verify the existing runner and requested capacity.
if [[ "$MODE" == --prepare ]]; then
 [[ "$BLOCKERS" == 0 ]] || exit 1
 RUNNER_ORIGINAL=$("${SYSTEM_DOCKER[@]}" inspect zoebuild-runner-runner-1 --format '{{.Id}} {{.Image}} {{.State.StartedAt}} {{.State.Running}}')
 [[ "$RUNNER_ORIGINAL" == *' true' ]] || exit 1
 python3 - "$CAPACITY" <<'PY'
import os,sys
n=int(sys.argv[1]);m={k.rstrip(':'):int(v.split()[0]) for k,v in (l.split(':',1) for l in open('/proc/meminfo')) if v.split() and v.split()[0].isdigit()}
assert m['MemAvailable']>=n*640*1024+1024*1024,'Insufficient available memory'
assert os.cpu_count()>=2 and os.statvfs('/opt').f_bavail*os.statvfs('/opt').f_frsize>=5*1024**3,'Insufficient CPU or storage'
PY
 if ! id "$ACCOUNT" >/dev/null 2>&1; then
  for cmd in docker dockerd-rootless-setuptool.sh dockerd-rootless.sh rootlesskit newuidmap newgidmap slirp4netns; do command -v "$cmd" >/dev/null || { echo "BLOCKER=ROOTLESS_PREREQUISITE:$cmd";exit 1; };done
  [[ $(stat -fc %T /sys/fs/cgroup) == cgroup2fs ]]
  id zoebuild-exec >/dev/null
  useradd --create-home --user-group --shell /bin/bash "$ACCOUNT"
  uid=$(id -u "$ACCOUNT"); home=$(getent passwd "$ACCOUNT" | cut -d: -f6)
  [[ $uid != 0 && $uid != "$(id -u zoebuild-exec)" ]]
  chmod 0700 "$home"
  python3 - "$ACCOUNT" <<'PY'
import sys
for file in ('/etc/subuid','/etc/subgid'):
 rows=[l.strip().split(':') for l in open(file) if l.strip() and not l.startswith('#')]
 entries=[(a,int(b),int(c)) for a,b,c in rows]
 mine=[(b,c) for a,b,c in entries if a==sys.argv[1]]
 assert len(mine)==1 and mine[0][1]>=65536,file
 b,c=mine[0]
 assert all(a==sys.argv[1] or b+c<=x or x+y<=b for a,x,y in entries),file
PY
  drop=/etc/systemd/system/user@$uid.service.d
  install -d -o root -g root -m 0755 "$drop"
  test ! -e "$drop/zoebuild-hosting.conf"
  printf '[Service]\nDelegate=cpu cpuset io memory pids\n' > "$drop/zoebuild-hosting.conf"
  chmod 0644 "$drop/zoebuild-hosting.conf"
  systemctl daemon-reload
  loginctl enable-linger "$ACCOUNT"
  systemctl start "user@$uid.service"
  for i in $(seq 1 30); do [[ -S /run/user/$uid/bus ]] && break; sleep 1; done
  test -S /run/user/$uid/bus
  as_new(){ sudo -H -u "$ACCOUNT" env -u DOCKER_HOST -u DOCKER_CONTEXT XDG_RUNTIME_DIR="/run/user/$uid" DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$uid/bus" "$@"; }
  as_new dockerd-rootless-setuptool.sh install --force </dev/null
  as_new systemctl --user enable --now docker
  for i in $(seq 1 30); do [[ -S /run/user/$uid/docker.sock ]] && break; sleep 1; done
  test -S /run/user/$uid/docker.sock
  echo HOSTING_EXECUTOR_CREATED=PASS
 fi
 uid=$(id -u "$ACCOUNT")
 [[ $uid != 0 && $uid != "$(id -u zoebuild-exec)" ]]
 [[ -S /run/user/$uid/docker.sock ]] || { echo BLOCKER=EXISTING_HOSTING_ACCOUNT_NEEDS_RECONCILIATION;exit 1; }
 if [[ "$PULL" == --pull-reviewed-image ]]; then
  sudo -H -u "$ACCOUNT" env -u DOCKER_HOST -u DOCKER_CONTEXT XDG_RUNTIME_DIR="/run/user/$uid" docker --host "unix:///run/user/$uid/docker.sock" image inspect "$IMAGE" >/dev/null 2>&1 || sudo -H -u "$ACCOUNT" env -u DOCKER_HOST -u DOCKER_CONTEXT XDG_RUNTIME_DIR="/run/user/$uid" docker --host "unix:///run/user/$uid/docker.sock" pull --platform linux/amd64 "$IMAGE" </dev/null
 fi
 [[ $("${SYSTEM_DOCKER[@]}" inspect zoebuild-runner-runner-1 --format '{{.Id}} {{.Image}} {{.State.StartedAt}} {{.State.Running}}') == "$RUNNER_ORIGINAL" ]]
fi
printf '\n=== EXISTING GATEWAY (NO CONFIGURATION CHANGES) ===\n'
"${SYSTEM_DOCKER[@]}" ps --format '{{.Names}} {{.Ports}}' | grep -E 'caddy|zoebuild-runner' || true
if ! id "$ACCOUNT" >/dev/null 2>&1; then
 block HOSTING_ACCOUNT_MISSING
else
 UID_P=$(id -u "$ACCOUNT"); GID_P=$(id -g "$ACCOUNT"); HOME_P=$(getent passwd "$ACCOUNT" | cut -d: -f6)
 if [[ "$UID_P" == 0 || "$UID_P" == "$(id -u zoebuild-exec 2>/dev/null || echo missing)" ]]; then block HOSTING_IDENTITY_COLLISION; fi
 SOCKET=/run/user/$UID_P/docker.sock
 as_publisher(){ sudo -H -u "$ACCOUNT" env -u DOCKER_HOST -u DOCKER_CONTEXT XDG_RUNTIME_DIR="/run/user/$UID_P" "$@"; }
 if [[ ! -S "$SOCKET" ]]; then block HOSTING_ROOTLESS_SOCKET_MISSING
 else
  if ! as_publisher python3 -B - "$UID_P" "$IMAGE" "$REV" "$HOME_P" <<'PY'
import json,subprocess,sys,os
uid,image,rev,home=sys.argv[1:]; d=['/usr/bin/docker','--host','unix:///run/user/'+uid+'/docker.sock']
def output(a):return subprocess.check_output(d+a)
i=json.loads(output(['info','--format','{{json .}}']))
assert any(v.split(',')[0]=='name=rootless' for v in i['SecurityOptions']) and str(i['CgroupVersion'])=='2' and i['CgroupDriver']=='systemd'
assert all(i[k] is True for k in ('MemoryLimit','SwapLimit','CpuCfsQuota','PidsLimit'))
assert i['DockerRootDir']==home+'/.local/share/docker'
assert not output(['ps','-aq']).strip(),'Dedicated executor is not empty; reconcile before initial installation'
print('HOSTING_ENGINE=PASS')
try: im=json.loads(output(['image','inspect',image]))[0]
except subprocess.CalledProcessError:raise SystemExit('HOSTING_IMAGE_NOT_LOCAL')
assert image in im['RepoDigests'] and im['Config']['Labels']['org.opencontainers.image.revision']==rev and im['Os']=='linux' and im['Architecture']=='amd64'
assert im['Config']['User']=='1000:1000' and im['Config']['Entrypoint']==['node','--experimental-strip-types','/opt/zoebuild/launch.mjs']
print('HOSTING_IMAGE=PASS')
PY
  then block HOSTING_ENGINE_OR_IMAGE; fi
 fi
 if ! as_publisher python3 - "$HOME_P" <<'PY'
import os,stat,socket,struct,sys,pathlib
p=pathlib.Path(sys.argv[1])/'.zb-db-upstream'; s=p/'postgres.sock'
a=p.lstat(); b=s.lstat()
assert p.resolve()==p and stat.S_ISDIR(a.st_mode) and a.st_uid==os.getuid() and a.st_gid==os.getgid() and stat.S_IMODE(a.st_mode)==0o700
assert stat.S_ISSOCK(b.st_mode) and b.st_uid==os.getuid() and b.st_gid==os.getgid() and stat.S_IMODE(b.st_mode)==0o600
with socket.socket(socket.AF_UNIX,socket.SOCK_STREAM) as sock:
 sock.settimeout(5);sock.connect(str(s));sock.sendall(struct.pack('!II',8,80877103));assert sock.recv(1)==b'S'
print('HOSTING_DB_TRANSPORT_TLS_NEGOTIATION=PASS')
PY
 then echo RELEASE_BLOCKER=HOSTING_DB_UPSTREAM_NOT_READY; fi
fi
if ! python3 - "$CAPACITY" <<'PY'
import os,sys
n=int(sys.argv[1]);m={k.rstrip(':'):int(v.split()[0]) for k,v in (l.split(':',1) for l in open('/proc/meminfo')) if v.split() and v.split()[0].isdigit()}
assert m['MemAvailable']>=n*640*1024+1024*1024,'Insufficient available memory for requested capacity and 1GiB headroom'
assert os.cpu_count()>=2,'Insufficient CPUs'
assert os.statvfs('/opt').f_bavail*os.statvfs('/opt').f_frsize>=5*1024**3,'Less than 5GiB disk headroom'
PY
then block HOSTING_CAPACITY; fi
printf '\nPRODUCTION_HOSTING_INSTALL_BLOCKERS=%s\n' "$BLOCKERS"
if ((BLOCKERS)); then echo 'PRODUCTION_HOSTING_PREPARE=BLOCKED'; exit 1; fi
if [[ "$MODE" == --check ]]; then echo 'PRODUCTION_HOSTING_PREPARE=CHECK_PASS'; exit 0; fi
# The immutable code destination is unique to the bundled source. Never replace prior files or user data.
RUNNER_BEFORE=$("${SYSTEM_DOCKER[@]}" inspect zoebuild-runner-runner-1 --format '{{.Id}} {{.Image}} {{.State.StartedAt}} {{.State.Running}}')
PIN=$(sha256sum CONTROLLER.sha256 | cut -c1-16)
DEST=/opt/zoebuild-hosting-$PIN
CONF=/etc/zoebuild-hosting/runtime.json
UNIT=/etc/systemd/system/zoebuild-committed-gateway.service
WORK=$(mktemp -d /opt/.zb-hosting-stage.XXXXXXXX)
trap 'rm -rf -- "$WORK"' EXIT
# Prepare expected policy and service before installing any file.
python3 - "$WORK/runtime.json" "$IMAGE" "$REV" "$DOMAIN" "$CAPACITY" "$EXPECTED_HOST" <<'PY'
import sys,json
p,image,revision,domain,capacity,hostname=sys.argv[1:]
open(p,'w').write(json.dumps(dict(hostname=hostname,image=image,revision=revision,publicDomain=domain,maxCandidates=int(capacity)),sort_keys=True,indent=2)+'\n')
PY
cat > "$WORK/zoebuild-committed-gateway.service" <<EOF
[Unit]
Description=ZoeBuild committed customer application gateway (loopback only)
After=network-online.target user@${UID_P}.service
Wants=network-online.target
[Service]
Type=simple
User=$ACCOUNT
Group=$ACCOUNT
Environment=HOME=$HOME_P
Environment=XDG_RUNTIME_DIR=/run/user/$UID_P
Environment=PYTHONDONTWRITEBYTECODE=1
WorkingDirectory=$DEST
ExecStart=/usr/bin/python3 -B $DEST/production_gateway.py
Restart=on-failure
RestartSec=3
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=read-only
PrivateTmp=yes
UMask=0077
[Install]
WantedBy=multi-user.target
EOF
for p in "$DEST" /etc/zoebuild-hosting; do
 if [[ -e "$p" || -L "$p" ]]; then [[ -d "$p" && ! -L "$p" && $(stat -c '%u' "$p") == 0 ]] || exit 1; fi
done
for p in "$CONF" "$UNIT"; do
 if [[ -e "$p" || -L "$p" ]]; then [[ -f "$p" && ! -L "$p" && $(stat -c '%u' "$p") == 0 ]] || exit 1; cmp "$WORK/$(basename "$p")" "$p"; fi
done
if [[ -d "$DEST" ]]; then
 for f in controller/*; do test ! -L "$DEST/$(basename "$f")"; cmp "$f" "$DEST/$(basename "$f")"; done
else
 install -d -o root -g root -m 0755 "$WORK/code"
 for f in controller/*; do install -o root -g root -m 0644 "$f" "$WORK/code/$(basename "$f")"; done
 mv -T "$WORK/code" "$DEST"
fi
install -d -o root -g root -m 0755 /etc/zoebuild-hosting
[[ -f "$CONF" ]] || install -o root -g root -m 0644 "$WORK/runtime.json" "$CONF"
# Guard validates actual root-owned policy, runtime and local image before listener startup.
as_publisher python3 -B - "$DEST" <<'PY'
import sys
sys.path.insert(0,sys.argv[1]);import production_runtime as r,publication_runtime as pilot
cfg,p=r.guard();assert not cfg['projects'];d=r.docker(p.pw_uid);pilot.verify_image(d,cfg['image'],cfg['revision'],production=True)
print('HOSTING_OPERATOR_POLICY=PASS')
PY
systemd-analyze verify "$WORK/zoebuild-committed-gateway.service"
[[ -f "$UNIT" ]] || install -o root -g root -m 0644 "$WORK/zoebuild-committed-gateway.service" "$UNIT"
systemctl daemon-reload
systemctl enable --now zoebuild-committed-gateway.service
for i in $(seq 1 20); do
 if curl -sS --max-time 2 -o /dev/null -w '%{http_code}' -H "Host: not-published.$DOMAIN" http://127.0.0.1:33109/ 2>/dev/null | grep -qx 404; then break; fi
 sleep 1
done
systemctl is-active --quiet zoebuild-committed-gateway.service
[[ $(curl -sS --max-time 5 -o /dev/null -w '%{http_code}' -H "Host: not-published.$DOMAIN" http://127.0.0.1:33109/) == 404 ]]
[[ $(ss -H -ltn 'sport = :33109' | awk '{print $4}') == '127.0.0.1:33109' ]]
[[ $("${SYSTEM_DOCKER[@]}" inspect zoebuild-runner-runner-1 --format '{{.Id}} {{.Image}} {{.State.StartedAt}} {{.State.Running}}') == "$RUNNER_BEFORE" ]]
echo 'EXISTING_RUNNER_UNCHANGED=PASS'
printf 'HOSTING_CONTROLLER_DIR=%s\n' "$DEST"
printf 'HOSTING_FORCED_COMMAND=/usr/bin/python3 -B %s/production_hosted_control.py --ssh\n' "$DEST"
echo 'UNPUBLISHED_HOSTNAME_DENIED=PASS'
echo 'PRODUCTION_HOSTING_LOOPBACK_GATEWAY=PASS'
echo 'PUBLIC_DNS_TLS_AND_RELEASE_ACTIVATION=NOT_PERFORMED'
