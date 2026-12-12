#!/usr/bin/env bash
# Sourced by deploy-zoebuild.sh only after existing Web/DB17 identity guards.
# COMPOSE is the existing Web Compose project command, never another stack.
verify_zoebuild_worker_image() (
  set -Eeuo pipefail
  umask 077
  [[ ( "$#" == 3 || ( "$#" == 4 && "$4" == --release-check ) ) && "$1" =~ ^[a-z0-9][a-z0-9-]{0,38}$ && "$2" =~ ^[0-9a-f]{40}$ && "$3" =~ ^sha256:[0-9a-f]{64}$ ]] || { echo WORKER_IMAGE_IDENTITY_INVALID >&2; exit 2; }
  local owner="$1" revision="$2" digest="$3" image observed log
  local -a command=(zoebuild-generation-preflight) markers=(WORKER_VIDEO_CODEC=PASS WORKER_POSTGRES_COPY_TOOLS=PASS WORKER_PRODUCTION_PLATFORM_DATABASE_IDENTITY=PASS WORKER_DATABASE_READ_ONLY=PASS WORKER_DURABLE_AUTHORITY_SCHEMA=PASS WORKER_CANDIDATE_COMMERCE_AUTHORITY_SCHEMA=PASS WORKER_APPLICATION_DATABASE_ADMISSION=PASS WORKER_RUNTIME_IMPORT_GATE=PASS GENERATION_DISPATCHED=NO)
  if [[ "${4:-}" == --release-check ]]; then
    command+=(--release-check)
    markers+=(WORKER_PRODUCTION_TEXT_POLICY=PASS WORKER_PRODUCTION_TEXT_SECRET_CONFIGURATION=PASS WORKER_LIVE_CATALOG_SELECTION=PASS)
  fi
  image="ghcr.io/$owner/zoeskoul-zoebuild@$digest"
  # A tag is not sufficient: require exact locally available repository digest
  # and the reviewed source revision label before starting the check container.
  if ! observed="$(docker image inspect "$image" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' 2>/dev/null)" || [[ "$observed" != "$revision" ]]; then
    echo WORKER_IMAGE_REVISION_MISMATCH_OR_NOT_LOCAL >&2; exit 1
  fi
  if ! docker image inspect "$image" --format '{{json .RepoDigests}}' 2>/dev/null | python3 -c 'import json,sys;sys.exit(0 if sys.argv[1] in (json.load(sys.stdin) or []) else 1)' "$image"; then
    echo WORKER_IMAGE_DIGEST_MISMATCH >&2; exit 1
  fi
  export ZOEBUILD_PREFLIGHT_IMAGE="$image"
  log="$(mktemp)"
  trap 'rm -f -- "$log"' EXIT
  # Compose env_file semantics are identical to the application. No pull,
  # dependencies, public ports, persistent volumes or provider execution.
  if ! "${COMPOSE[@]}" --profile v1-preflight run --rm --no-deps --pull never -T "${command[@]}" >"$log" 2>&1; then
    echo WORKER_IMAGE_PREFLIGHT=FAIL >&2
    # Never print raw container/Compose errors (connection strings may appear).
    grep -E '^WORKER_(RUNTIME_IMPORT_GATE=FAIL PHASE=[a-z-]+|ERROR_CODE=[A-Z0-9_]{1,80})$' "$log" >&2 || true
    exit 1
  fi
  local marker
  for marker in "${markers[@]}"; do
    if ! grep -Fxq "$marker" "$log"; then echo WORKER_IMAGE_PREFLIGHT_MARKER_MISSING >&2; exit 1; fi
    printf '%s\n' "$marker"
  done
  if [[ "${4:-}" == --release-check ]]; then echo WORKER_RELEASE_CONFIGURATION_CHECK=PASS; fi
  echo WORKER_IMAGE_PREFLIGHT=PASS
  echo PRODUCTION_SERVICES_ACTIVATED=NO
)
