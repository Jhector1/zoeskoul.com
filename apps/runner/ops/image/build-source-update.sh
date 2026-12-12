#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
ROOT="$(cd "$SCRIPT_DIR/../../../.." && pwd -P)"
DOCKERFILE="$ROOT/apps/runner/ops/image/Dockerfile.source-update"
[[ -f "$DOCKERFILE" ]] || DOCKERFILE="$SCRIPT_DIR/Dockerfile.source-update"
EXTRACTOR="$SCRIPT_DIR/extract-source-update.py"
RUNTIME_UID=1001
RUNTIME_GID=1001

usage() {
  echo 'Usage:' >&2
  echo '  build-source-update.sh package ARCHIVE' >&2
  echo '  build-source-update.sh build ARCHIVE BASE_IMAGE EXPECTED_BASE_ID TARGET_IMAGE' >&2
  echo '  build-source-update.sh accept TARGET_IMAGE' >&2
  exit 2
}

sha256_file() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | awk '{print $1}'
  else shasum -a 256 "$1" | awk '{print $1}'
  fi
}

require_image_ref() {
  [[ "$1" =~ ^[A-Za-z0-9._/:@-]{3,240}$ ]] || { echo 'INVALID_IMAGE_REFERENCE' >&2; exit 2; }
}

package_overlay() {
  local archive="$1" tmp emitted lock_sha overlay_sha contract_sha package packages
  [[ "$archive" = /* ]] || { echo 'ARCHIVE_PATH_MUST_BE_ABSOLUTE' >&2; exit 2; }
  [[ ! -e "$archive" ]] || { echo 'ARCHIVE_ALREADY_EXISTS' >&2; exit 2; }
  packages="$(python3 "$EXTRACTOR" source-packages)"
  for package in $packages; do
    [[ -d "$ROOT/packages/$package/src" ]] || { echo 'SOURCE_OVERLAY_PACKAGE_MISSING' >&2; exit 2; }
    if find "$ROOT/packages/$package/src" -type l -print -quit | grep -q .; then
      echo 'SOURCE_OVERLAY_SYMLINK_REFUSED' >&2; exit 2
    fi
  done
  if find "$ROOT/apps/runner/src" -type l -print -quit | grep -q .; then
    echo 'SOURCE_OVERLAY_SYMLINK_REFUSED' >&2; exit 2
  fi
  lock_sha="$(sha256_file "$ROOT/pnpm-lock.yaml")"
  contract_sha="$(python3 "$EXTRACTOR" contract "$ROOT")"
  tmp="$(mktemp -d)"
  emitted="$(mktemp -d "$ROOT/apps/runner/.runner-dist.XXXXXXXX")"
  trap 'rm -rf "$tmp" "$emitted"' EXIT
  # Clean output retains Node's normal workspace module resolution for smoke
  # and prevents removed routes from surviving in a source-only image.
  pnpm --dir "$ROOT/apps/runner" exec tsc -p tsconfig.json --outDir "$emitted"
  (cd "$ROOT/apps/runner" && node --import=tsx "$emitted/runtimeWorkspaceSmoke.js")
  mkdir -p "$tmp/app/apps/runner"
  cp -R "$emitted" "$tmp/app/apps/runner/dist"
  cp -R "$ROOT/apps/runner/src" "$tmp/app/apps/runner/src"
  for package in $packages; do
    mkdir -p "$tmp/app/packages/$package"
    cp -R "$ROOT/packages/$package/src" "$tmp/app/packages/$package/src"
  done
  [[ "$(python3 "$EXTRACTOR" contract "$ROOT")" = "$contract_sha" ]] || { echo 'SOURCE_CONTRACT_CHANGED_DURING_PACKAGE' >&2; exit 3; }
  printf 'format=zoebuild-runner-source-overlay-v2\nlock_sha256=%s\nworkspace_contract_sha256=%s\nruntime_uid=%s\nruntime_gid=%s\n' \
    "$lock_sha" "$contract_sha" "$RUNTIME_UID" "$RUNTIME_GID" > "$tmp/app/.zoebuild-runner-source-overlay"
  COPYFILE_DISABLE=1 tar --format=ustar -cf "$archive" -C "$tmp" app
  overlay_sha="$(sha256_file "$archive")"
  rm -rf "$tmp" "$emitted"
  trap - EXIT
  printf 'RUNNER_SOURCE_OVERLAY=PACKAGED\nLOCK_SHA256=%s\nOVERLAY_SHA256=%s\n' "$lock_sha" "$overlay_sha"
}

build_overlay() {
  local archive="$1" base="$2" expected_id="$3" target="$4"
  local actual_id manifest lock_sha base_lock context contract_sha base_contract
  [[ -f "$archive" && ! -L "$archive" ]] || { echo 'OVERLAY_ARCHIVE_NOT_REGULAR' >&2; exit 2; }
  require_image_ref "$base"; require_image_ref "$target"
  [[ "$expected_id" =~ ^sha256:[0-9a-f]{64}$ ]] || { echo 'INVALID_EXPECTED_BASE_ID' >&2; exit 2; }
  actual_id="$(docker image inspect "$base" --format '{{.Id}}')"
  [[ "$actual_id" = "$expected_id" ]] || { echo 'BASE_IMAGE_ID_MISMATCH' >&2; exit 3; }
  manifest="$(tar -xOf "$archive" app/.zoebuild-runner-source-overlay)"
  grep -qx 'format=zoebuild-runner-source-overlay-v2' <<< "$manifest" || { echo 'OVERLAY_FORMAT_INVALID' >&2; exit 3; }
  grep -qx "runtime_uid=$RUNTIME_UID" <<< "$manifest" || { echo 'OVERLAY_UID_INVALID' >&2; exit 3; }
  grep -qx "runtime_gid=$RUNTIME_GID" <<< "$manifest" || { echo 'OVERLAY_GID_INVALID' >&2; exit 3; }
  lock_sha="$(sed -n 's/^lock_sha256=//p' <<< "$manifest")"
  [[ "$lock_sha" =~ ^[0-9a-f]{64}$ ]] || { echo 'OVERLAY_LOCK_INVALID' >&2; exit 3; }
  base_lock="$(docker run --rm --pull=never --network=none --entrypoint sha256sum "$base" /app/pnpm-lock.yaml | awk '{print $1}')"
  [[ "$base_lock" = "$lock_sha" ]] || { echo 'BASE_DEPENDENCY_CONTRACT_MISMATCH_FULL_BUILD_REQUIRED' >&2; exit 4; }
  contract_sha="$(sed -n 's/^workspace_contract_sha256=//p' <<< "$manifest")"
  [[ "$contract_sha" =~ ^[0-9a-f]{64}$ ]] || { echo 'OVERLAY_WORKSPACE_CONTRACT_INVALID' >&2; exit 3; }
  base_contract="$(docker run --rm -i --pull=never --network=none --entrypoint python3 "$base" - contract /app < "$EXTRACTOR")"
  [[ "$base_contract" = "$contract_sha" ]] || { echo 'BASE_WORKSPACE_CONTRACT_MISMATCH_FULL_BUILD_REQUIRED' >&2; exit 4; }
  echo 'RUNNER_WORKSPACE_CONTRACT=PASS'
  context="$(mktemp -d)"
  trap 'rm -rf "$context"' EXIT
  cp "$archive" "$context/runner-source-overlay.tar"
  cp "$DOCKERFILE" "$context/Dockerfile"
  cp "$EXTRACTOR" "$context/extract-source-update.py"
  docker build --pull=false --network=none --build-arg "BASE_IMAGE=$base" \
    --build-arg "RUNTIME_UID=$RUNTIME_UID" --build-arg "RUNTIME_GID=$RUNTIME_GID" \
    --label "com.zoeskoul.runner.incremental.parent=$actual_id" \
    --label "com.zoeskoul.runner.incremental.overlay=$(sha256_file "$archive")" \
    --tag "$target" "$context"
  rm -rf "$context"
  trap - EXIT
}

accept_image() {
  local target="$1" configured
  require_image_ref "$target"
  configured="$(docker image inspect "$target" --format '{{index .Config "User"}}')"
  [[ "$configured" = "$RUNTIME_UID:$RUNTIME_GID" ]] || { echo 'IMAGE_DEFAULT_USER_INVALID' >&2; exit 5; }
  docker run --rm --pull=never --network=none --entrypoint node "$target" -e '
    const fs=require("node:fs");
    if(process.getuid?.()!==1001||process.getgid?.()!==1001)process.exit(10);
    for(const path of ["/app/apps/runner/dist/server.js","/app/apps/runner/dist/services/build/tanstackPreviewDockerTransport.js","/app/packages/build-executor-contracts/src/index.ts","/app/.zoebuild-runner-source-overlay"])fs.accessSync(path,fs.constants.R_OK);
    fs.accessSync("/app/apps/runner",fs.constants.X_OK);
    console.log("RUNNER_NON_ROOT_IMAGE_ACCEPTANCE=PASS");'
  docker run --rm --pull=never --network=none --read-only --cap-drop=ALL --security-opt=no-new-privileges --tmpfs /tmp:rw,nosuid,size=128m -e HOME=/tmp -e XDG_CACHE_HOME=/tmp/.cache --entrypoint node "$target" --import=tsx dist/runtimeWorkspaceSmoke.js
}

[[ $# -ge 1 ]] || usage
case "$1" in
  package) [[ $# -eq 2 ]] || usage; package_overlay "$2" ;;
  build) [[ $# -eq 5 ]] || usage; build_overlay "$2" "$3" "$4" "$5" ;;
  accept) [[ $# -eq 2 ]] || usage; accept_image "$2" ;;
  *) usage ;;
esac
