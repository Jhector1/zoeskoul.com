#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
[ -f .env ] || exit 1
set -a
# shellcheck disable=SC1091
. ./.env
set +a
. ./gateway-compose.sh
gateway_compose
"${GATEWAY_COMPOSE[@]}" exec -T caddy caddy validate --config /etc/caddy/Caddyfile >/dev/null
echo 'GATEWAY_CONFIG_HEALTH_PASS'
if [ "${RUNNER_PUBLIC_SMOKE:-false}" = true ]; then
  curl --fail --show-error --silent --head --max-time 15 "https://${RUNNER_DOMAIN}/healthz" >/dev/null
  echo 'GATEWAY_PUBLIC_TLS_PASS'
else
  echo 'Gateway public TLS not checked (set RUNNER_PUBLIC_SMOKE=true for release acceptance)'
fi

if [ "${ZOEBUILD_PUBLIC_INGRESS:-false}" = true ]; then
  # Random host makes collision with an allocated customer site negligible.
  probe="release-probe-$(openssl rand -hex 12).zoebuild.site"
  origin_status=$(curl --noproxy '*' --silent --show-error --max-time 15 \
    --cacert /opt/zoeskoul/secrets/zoebuild-public-origin-tls/ca.pem \
    --resolve "$probe:443:127.0.0.1" --output /dev/null \
    --write-out '%{http_code} %{ssl_verify_result}' "https://$probe/")
  [[ $origin_status == '404 0' ]] || { echo 'PUBLIC_INGRESS_ORIGIN_SMOKE_FAILED' >&2; exit 1; }
  edge_status=$(curl --silent --show-error --max-time 20 --output /dev/null \
    --write-out '%{http_code} %{ssl_verify_result}' "https://$probe/")
  [[ $edge_status == '404 0' ]] || { echo 'PUBLIC_INGRESS_EDGE_SMOKE_FAILED' >&2; exit 1; }
  echo 'PUBLIC_INGRESS_TLS_AND_DENIAL_PASS'

  if [ "${ZOEBUILD_NATIVE_PREVIEW_INGRESS:-false}" = true ]; then
    # Canonical checksum-bearing identity for the nonexistent "release_probe"
    # project. A 401 proves PSL-aware app configuration, the private edge
    # credential, WireGuard transport, signer and preview host classification.
    preview_probe=p-ojswyzlbonsv64dsn5rgk-8239bd994f.zoebuild.site
    preview_origin_status=$(curl --noproxy '*' --silent --show-error --max-time 15 \
      --cacert /opt/zoeskoul/secrets/zoebuild-public-origin-tls/ca.pem \
      --resolve "$preview_probe:443:127.0.0.1" --output /dev/null \
      --write-out '%{http_code} %{ssl_verify_result}' "https://$preview_probe/")
    [[ $preview_origin_status == '401 0' ]] || { echo 'NATIVE_PREVIEW_ORIGIN_SMOKE_FAILED' >&2; exit 1; }
    preview_edge_status=$(curl --silent --show-error --max-time 20 --output /dev/null \
      --write-out '%{http_code} %{ssl_verify_result}' "https://$preview_probe/")
    [[ $preview_edge_status == '401 0' ]] || { echo 'NATIVE_PREVIEW_EDGE_SMOKE_FAILED' >&2; exit 1; }
    echo 'NATIVE_PREVIEW_SIGNED_WIREGUARD_INGRESS_PASS'
  fi
fi
