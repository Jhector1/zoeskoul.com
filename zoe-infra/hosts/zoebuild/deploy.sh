#!/usr/bin/env bash
# Canonical public entrypoint for the coordinated Web + Runner release.
set -Eeuo pipefail
umask 077
HERE="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
exec python3 -B "$HERE/production/deployment/deploy.py" "$@"
