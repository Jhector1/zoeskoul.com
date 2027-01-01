#!/usr/bin/env bash
# Run only by the operator on a reviewed host. Installation starts in audit
# mode; no release image or build-cache deletion is authorized by installation.
set -euo pipefail
umask 077
[[ $(id -u) == 0 && $# == 1 && ( $1 == web || $1 == infra ) ]] || { echo HOUSEKEEPER_INSTALL_SCOPE; exit 1; }
role=$1
here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
# Same paths for a full checkout and a minimal transport bundle.
deployment="$here/../hosts/zoebuild/production/deployment"
lib=/usr/local/lib/zoe-housekeeper
conf=/etc/zoe-housekeeper
py=/usr/bin/python3
"$py" -I -B - "$deployment/release-v1.json" "$role" <<'PY'
import json, socket, sys
with open(sys.argv[1]) as f: m=json.load(f)
if socket.gethostname()!=m['HOSTS'][sys.argv[2]][1]: raise SystemExit('HOUSEKEEPER_HOST_SCOPE')
print('HOUSEKEEPER_HOST_SCOPE=PASS')
PY
# Test the exact source before touching systemd or replacing any installed code.
"$py" -I -B "$here/image_retention.py" --self-test
"$py" -I -B "$here/housekeeper_test.py"
# Stop only housekeeping, never Docker or a production service. An upgrade
# must not inherit an unreviewed automatic deletion policy.
# Never cut off a running eviction or leave an enabled timer silently stopped.
was_active=0
if systemctl is-active --quiet zoe-housekeeper.timer; then
  was_active=1
  systemctl stop zoe-housekeeper.timer
fi
restore_timer() {
  if [[ $was_active == 1 ]]; then systemctl start zoe-housekeeper.timer || true; fi
}
trap restore_timer EXIT
for i in $(seq 1 180); do
  state=$(systemctl show zoe-housekeeper.service -p ActiveState --value)
  case "$state" in inactive|failed|'') break;; esac
  sleep 2
done
state=$(systemctl show zoe-housekeeper.service -p ActiveState --value)
case "$state" in inactive|failed|'') ;; *) echo HOUSEKEEPER_ALREADY_RUNNING_RETRY_REQUIRED >&2; exit 1;; esac
# Disable the old policy under its existing deployment lock *before* replacing
# installed code. If that lock is busy, leave the old installation intact.
existing=0
if [[ -e "$conf/config.json" ]]; then
  existing=1
  "$py" -I -B "$lib/housekeeper.py" disable
fi
install -d -o root -g root -m 0755 "$lib" "$lib/deployment"
install -d -o root -g root -m 0700 "$conf"
install -o root -g root -m 0644 "$here/image_retention.py" "$here/housekeeper.py" "$here/housekeeper_recovery.py" "$lib/"
install -o root -g root -m 0644 "$deployment/release_retained_policy.py" "$deployment/platform_contract.py" "$lib/"
install -o root -g root -m 0600 "$deployment/release-v1.json" "$lib/release-v1.json"
# Canonical closure helper and its import dependencies; source is copied,
# not reimplemented. No historical controller is executed as a CLI.
for name in hosting_companions mail_release storage_release activation application_update catalog checks coordinated_activation coordinated_candidate coordinated_contracts coordinated_database coordinated_evidence coordinated_fence coordinated_host_review coordinated_journal coordinated_services corrective_release cutover_operations deploy learning_release learning_release_operator migration_authority payment_release payment_release_operator rehearsal release_build release_operator_common release_preflight runner_admission; do
  install -o root -g root -m 0644 "$deployment/$name.py" "$lib/deployment/$name.py"
done
if [[ $existing == 0 ]]; then
  "$py" -I -B "$lib/housekeeper.py" init-config --role "$role"
fi
install -o root -g root -m 0644 "$here/systemd/zoe-housekeeper.service" "$here/systemd/zoe-housekeeper.timer" /etc/systemd/system/
systemd-analyze verify /etc/systemd/system/zoe-housekeeper.service /etc/systemd/system/zoe-housekeeper.timer
systemctl daemon-reload
systemctl enable --now zoe-housekeeper.timer
systemctl is-active --quiet zoe-housekeeper.timer
trap - EXIT
printf '%s\n' HOUSEKEEPER_INSTALLED_AUDIT_ONLY=PASS
