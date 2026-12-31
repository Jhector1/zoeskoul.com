#!/usr/bin/env bash
# Operator transport for the exact current checkout. Never activates a release.
set -euo pipefail
umask 077
here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
root=$(git -C "$here" rev-parse --show-toplevel)
action=${1:-}
case "$action" in install|plan|cache|enable-cache|status|retirement-plan|enrollment-plan|reconcile) ;; *) echo 'usage: housekeeper-hosts.sh {install|plan|cache|enable-cache|status|retirement-plan|enrollment-plan|reconcile} [web|infra|both]' >&2; exit 2;; esac
scope=${2:-both}
case "$scope" in both) roles=(web infra);; web|infra) roles=("$scope");; *) exit 2;; esac
[[ $# -le 2 ]] || exit 2
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
if [[ $action == install ]]; then
  cd "$root"
  d=zoe-infra/hosts/zoebuild/production/deployment
  # Explicit source-only transport; no environment, DB, backups or credentials.
  COPYFILE_DISABLE=1 tar -czf "$work/bundle.tar.gz" \
    zoe-infra/production/image_retention.py zoe-infra/production/housekeeper.py \
    zoe-infra/production/housekeeper_recovery.py \
    zoe-infra/production/housekeeper_test.py zoe-infra/production/install-housekeeper.sh \
    zoe-infra/production/systemd/zoe-housekeeper.service zoe-infra/production/systemd/zoe-housekeeper.timer \
    "$d/release-v1.json" "$d"/*.py
  sha=$(python3 -B - "$work/bundle.tar.gz" <<'PY'
import hashlib,sys
with open(sys.argv[1],'rb') as f: print(hashlib.sha256(f.read()).hexdigest())
PY
)
fi
for role in "${roles[@]}"; do
  printf '\n===== HOUSEKEEPER %s: %s =====\n' "$action" "$role"
  ssh -tt "$role" 'sudo -v && echo SUDO_AUTH_READY'
  if [[ $action == install ]]; then
    remote=$(ssh -T "$role" 'umask 077; mktemp -d /tmp/zoe-housekeeper.XXXXXXXX')
    [[ $remote =~ ^/tmp/zoe-housekeeper\.[A-Za-z0-9]{8}$ ]] || { echo HOUSEKEEPER_REMOTE_PATH; exit 1; }
    scp "$work/bundle.tar.gz" "$role:$remote/bundle.tar.gz"
    ssh -T "$role" "sudo -n bash -s -- '$remote' '$role' '$sha'" <<'REMOTE'
set -euo pipefail
umask 077
source_dir=$1; role=$2; expected=$3
[[ $source_dir =~ ^/tmp/zoe-housekeeper\.[A-Za-z0-9]{8}$ && ( $role == web || $role == infra ) && $expected =~ ^[a-f0-9]{64}$ ]]
work=$(mktemp -d /var/tmp/zoe-housekeeper-install.XXXXXXXX)
trap 'rm -rf -- "$work"' EXIT
install -m 0600 "$source_dir/bundle.tar.gz" "$work/bundle.tar.gz"
printf '%s  %s\n' "$expected" "$work/bundle.tar.gz" | sha256sum -c -
tar --no-same-owner --no-same-permissions -xzf "$work/bundle.tar.gz" -C "$work"
bash "$work/zoe-infra/production/install-housekeeper.sh" "$role"
REMOTE
    ssh -T "$role" "rm -f -- '$remote/bundle.tar.gz' && rmdir -- '$remote'"
  elif [[ $action == reconcile ]]; then
    ssh -tt "$role" 'sudo -n /usr/bin/python3 -I -B /usr/local/lib/zoe-housekeeper/housekeeper.py reconcile'
  elif [[ $action == status ]]; then
    ssh -T "$role" 'sudo -n systemctl list-timers zoe-housekeeper.timer --all --no-pager; sudo -n journalctl -u zoe-housekeeper.service -n 20 --no-pager'
  else
    ssh -T "$role" "sudo -n /usr/bin/python3 -I -B /usr/local/lib/zoe-housekeeper/housekeeper.py $action"
  fi
done
