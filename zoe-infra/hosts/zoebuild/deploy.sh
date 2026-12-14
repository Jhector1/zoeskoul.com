#!/usr/bin/env bash
# Canonical public entrypoint for the coordinated Web + Runner release.
set -Eeuo pipefail
umask 077
HERE="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
case "${1:-}" in
  release-build)
    shift
    exec python3 -B "$HERE/production/deployment/release_build.py" "$@"
    ;;
  self-test)
    test "$#" -eq 1
    python3 -B "$HERE/production/deployment/release_build_test.py"
    ;;
  release-build-self-test)
    shift
    test "$#" -eq 0
    exec python3 -B "$HERE/production/deployment/release_build_test.py"
    ;;
esac
exec python3 -B "$HERE/production/deployment/deploy.py" "$@"
