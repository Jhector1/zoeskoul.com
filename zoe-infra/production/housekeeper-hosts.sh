#!/usr/bin/env bash
# Operator transport for the exact current checkout. Never activates a release.
set -euo pipefail
umask 077
here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
root=$(cd "$here/../.." && pwd -P)
action=${1:-}
case "$action" in check|install|plan|cache|enable-cache|status|retirement-plan|enrollment-plan|reconcile) ;; *) echo 'usage: housekeeper-hosts.sh {check|install|plan|cache|enable-cache|status|retirement-plan|enrollment-plan|reconcile} [web|infra|both]' >&2; exit 2;; esac
scope=${2:-both}
case "$scope" in both) roles=(web infra);; web|infra) roles=("$scope");; *) exit 2;; esac
[[ $# -le 2 ]] || exit 2
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
if [[ $action == install || $action == check ]]; then
  cd "$root"
  d=zoe-infra/hosts/zoebuild/production/deployment
  # Explicit source-only transport; no environment, DB, backups or credentials.
  sources=( \
    zoe-infra/production/image_retention.py zoe-infra/production/housekeeper.py \
    zoe-infra/production/housekeeper_recovery.py \
    zoe-infra/production/housekeeper_test.py zoe-infra/production/install-housekeeper.sh \
    zoe-infra/production/systemd/zoe-housekeeper.service zoe-infra/production/systemd/zoe-housekeeper.timer \
    "$d/release-v1.json" "$d"/*.py )
  if [[ -e .git ]]; then
    [[ $(git branch --show-current) == main && -z $(git status --porcelain -uall) ]] || exit 1
    git ls-files --error-unmatch -- "${sources[@]}" >/dev/null
    git archive --format=tar.gz HEAD -- "${sources[@]}" > "$work/bundle.tar.gz"
  else
    python3 -B - "${sources[@]}" <<'CHECK'
import hashlib,json,pathlib,re,sys
P=pathlib.Path
revision=P('REVISION').read_text().strip()
if not re.fullmatch('[0-9a-f]{40}',revision) or json.loads(P('activation-manifest.json').read_bytes())['controller_commit']!=revision:
    sys.exit('HOUSEKEEPER_RELEASE_SCOPE')
sums={n:h for h,n in (line.split('  ',1) for line in P('SHA256SUMS').read_text().splitlines())}
for name in ['REVISION','activation-manifest.json','zoe-infra/production/housekeeper-hosts.sh',*sys.argv[1:]]:
    p=P(name)
    if not p.is_file() or p.resolve()!=p.absolute() or hashlib.sha256(p.read_bytes()).hexdigest()!=sums.get(name):
        sys.exit('HOUSEKEEPER_BUNDLE_DRIFT '+name)
CHECK
    COPYFILE_DISABLE=1 tar -czf "$work/bundle.tar.gz" "${sources[@]}"
  fi
  sha=$(python3 -B - "$work/bundle.tar.gz" <<'PY'
import hashlib,sys
with open(sys.argv[1],'rb') as f: print(hashlib.sha256(f.read()).hexdigest())
PY
)
  if [[ $action == check ]]; then
    mkdir "$work/check"
    tar -xzf "$work/bundle.tar.gz" -C "$work/check"
    cd "$work/check"
    for file in "${sources[@]}"; do cmp "$root/$file" "$file"; done
    bash -n zoe-infra/production/install-housekeeper.sh
    python3 -I -B zoe-infra/production/housekeeper_test.py HousekeeperTests.test_platform_slots_bound_to_pending_journal_and_exact_retry HousekeeperTests.test_platform_handoff_requires_complete_receipt_and_disjoint_targets
    echo HOUSEKEEPER_TRANSPORT_CHECK=PASS
    exit 0
  fi
fi
for role in "${roles[@]}"; do
  printf '\n===== HOUSEKEEPER %s: %s =====\n' "$action" "$role"
  if [[ $action == install ]]; then
    remote=$(ssh -T "$role" 'umask 077; mktemp -d /tmp/zoe-housekeeper.XXXXXXXX')
    [[ $remote =~ ^/tmp/zoe-housekeeper\.[A-Za-z0-9]{8}$ ]] || { echo HOUSEKEEPER_REMOTE_PATH; exit 1; }
    scp "$work/bundle.tar.gz" "$role:$remote/bundle.tar.gz"
    # Keep the password prompt and sudo command on one remote TTY.
    program=$(python3 -c 'import sys,shlex; print(shlex.quote(sys.stdin.read()))' <<'REMOTE'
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
)
    ssh -tt "$role" "sudo bash -c $program -- '$remote' '$role' '$sha'"
    ssh -T "$role" "rm -f -- '$remote/bundle.tar.gz' && rmdir -- '$remote'"
  elif [[ $action == reconcile ]]; then
    ssh -tt "$role" 'sudo /usr/bin/python3 -I -B /usr/local/lib/zoe-housekeeper/housekeeper.py reconcile'
  elif [[ $action == status ]]; then
    ssh -tt "$role" 'sudo systemctl list-timers zoe-housekeeper.timer --all --no-pager; sudo journalctl -u zoe-housekeeper.service -n 20 --no-pager'
  else
    ssh -tt "$role" "sudo /usr/bin/python3 -I -B /usr/local/lib/zoe-housekeeper/housekeeper.py $action"
  fi
done
