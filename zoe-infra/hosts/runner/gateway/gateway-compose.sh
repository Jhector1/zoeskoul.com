#!/usr/bin/env bash
# Sourced by deploy.sh and smoke-test.sh after loading the private gateway .env.
# Customer hosting is independent of the Runner route selection.
gateway_compose() {
  local mode=${ZOEBUILD_PUBLIC_INGRESS:-false}
  local project=${COMPOSE_PROJECT_NAME:-zoeskoul-runner-gateway}
  local ids id mounts domain tls socket preview secret
  GATEWAY_COMPOSE=(docker compose --project-name "$project" --env-file .env -f compose.yml)
  case "$mode" in
    true)
      [[ ${GATEWAY_SCHEME:-https} == https ]] || { echo 'PUBLIC_INGRESS_REQUIRES_HTTPS' >&2; return 1; }
      for domain in "$RUNNER_DOMAIN" "$JUDGE0_DOMAIN"; do
        domain=$(printf '%s' "$domain" | LC_ALL=C tr '[:upper:]' '[:lower:]')
        domain=${domain%.}
        case "$domain" in zoebuild.site|*.zoebuild.site) echo 'PUBLIC_INGRESS_DOMAIN_OVERLAP' >&2; return 1;; esac
      done
      tls=/opt/zoeskoul/secrets/zoebuild-public-origin-tls
      socket=/var/lib/zoebuild-hosting-ingress/gateway.sock
      [[ -r $tls/origin.pem && -r $tls/origin.key && -r $tls/ca.pem && -S $socket ]] || { echo 'PUBLIC_INGRESS_PREREQUISITES_MISSING' >&2; return 1; }
      systemctl is-active --quiet zoebuild-committed-gateway.service || return 1
      systemctl is-active --quiet zoebuild-hosting-ingress.socket || return 1
      preview=${ZOEBUILD_NATIVE_PREVIEW_INGRESS:-false}
      case "$preview" in
        true)
          secret=${ZOEBUILD_NATIVE_PREVIEW_EDGE_SHARED_SECRET:-}
          [[ ${#secret} -ge 32 && $secret != *[[:space:]]* && $secret != *replace-* ]] || { echo 'NATIVE_PREVIEW_EDGE_SECRET_INVALID' >&2; return 1; }
          ZOEBUILD_NATIVE_PREVIEW_ROUTE_FILE=routes/zoebuild-preview-enabled.caddy
          ;;
        false) ZOEBUILD_NATIVE_PREVIEW_ROUTE_FILE=routes/zoebuild-preview-disabled.caddy ;;
        *) echo 'NATIVE_PREVIEW_INGRESS_SELECTION_INVALID' >&2; return 1;;
      esac
      export ZOEBUILD_NATIVE_PREVIEW_ROUTE_FILE
      GATEWAY_COMPOSE+=(-f compose.public.yml)
      ;;
    false)
      # A routine deploy must never accidentally remove an already-live customer
      # site because an old .env lacks the explicit production selection.
      ids=$(docker ps -aq --filter "label=com.docker.compose.project=$project" --filter 'label=com.docker.compose.service=caddy') || return 1
      for id in $ids; do
        mounts=$(docker inspect "$id" --format '{{range .Mounts}}{{println .Destination}}{{end}}') || return 1
        if grep -Eq '^/run/zoebuild-hosting-ingress(/|$)' <<< "$mounts"; then
          echo 'PUBLIC_INGRESS_ALREADY_CONFIGURED: set ZOEBUILD_PUBLIC_INGRESS=true; refusing to remove the live customer route' >&2
          return 1
        fi
      done
      ;;
    *) echo 'PUBLIC_INGRESS_SELECTION_INVALID' >&2; return 1;;
  esac
}
