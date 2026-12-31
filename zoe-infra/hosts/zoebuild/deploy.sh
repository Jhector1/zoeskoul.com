#!/usr/bin/env bash
# Canonical public entrypoint for the coordinated Web + Runner release.
set -Eeuo pipefail
umask 077
HERE="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
case "${1:-}" in
  coordinated-accounts-payment)
    shift
    exec python3 -B "$HERE/production/deployment/coordinated_candidate.py" "$@"
    ;;
  coordinated-accounts-payment-self-test)
    shift
    test "$#" -eq 0
    cd "$HERE/production/deployment"
    exec python3 -B -m unittest -v coordinated_activation_test coordinated_postgres_test coordinated_host_review_test release_accounts_candidate_test release_accounts_preflight_test release_candidate_review_test release_preflight_test
    ;;
  release)
    shift
    exec python3 -B "$HERE/production/deployment/release_automation.py" "$@"
    ;;
  release-status)
    shift
    exec python3 -B "$HERE/production/deployment/release_automation.py" --status "$@"
    ;;
  release-automation-self-test)
    shift
    test "$#" -eq 0
    (cd "$HERE/production/deployment" && python3 -B -m unittest -v release_automation_test release_prepare_recovery_test)
    exit 0
    ;;
  release-build)
    shift
    exec python3 -B "$HERE/production/deployment/release_build.py" "$@"
    ;;
  release-bind-hosted)
    shift
    exec python3 -B "$HERE/production/deployment/release_bind_hosted.py" "$@"
    ;;
  release-stage-hosted)
    shift
    exec python3 -B "$HERE/production/deployment/release_stage_hosted.py" "$@"
    ;;
  release-stage-hosted-self-test)
    shift
    test "$#" -eq 0
    (cd "$HERE/production/deployment" && python3 -B -m unittest -v release_stage_hosted_test release_bind_hosted_test)
    exit 0
    ;;
  release-prepare)
    shift
    exec python3 -B "$HERE/production/deployment/release_prepare.py" "$@"
    ;;
  release-prepare-self-test)
    shift
    test "$#" -eq 0
    python3 -B "$HERE/production/deployment/release_prepare_test.py"
    (cd "$HERE/production/deployment" && python3 -B -c 'import application_update as x; x.stage_selftest(); x.prepare_selftest()')
    exit 0
    ;;
  release-preflight)
    shift
    exec python3 -B "$HERE/production/deployment/release_preflight.py" "$@"
    ;;
  release-preflight-self-test)
    shift
    test "$#" -eq 0
    exec python3 -B "$HERE/production/deployment/release_preflight_test.py"
    ;;
  preview-resource-preflight|preview-resource-self-test)
    ACTION="${1#preview-resource-}"
    shift
    exec python3 -B "$HERE/production/deployment/preview_resource_preflight.py" "$ACTION" "$@"
    ;;
  fly-preview-status|fly-preview-self-test)
    ACTION="${1#fly-preview-}"
    shift
    exec python3 -B "$HERE/production/deployment/fly_preview_status.py" "$ACTION" "$@"
    ;;
  preview-project-stop)
    shift
    exec python3 -B "$HERE/production/deployment/preview_project_stop.py" "$@"
    ;;
  hosting-resource-preflight)
    shift
    exec python3 -B "$HERE/production/deployment/hosting_upgrade.py" resource-preflight "$@"
    ;;
  update-recover-renewal-prewrite)
    shift
    exec python3 -B "$HERE/production/deployment/renewal_prewrite_recovery.py" "$@"
    ;;
  update-forward-recovery)
    shift
    exec python3 -B "$HERE/production/deployment/routine_forward_recovery.py" "$@"
    ;;
  hosted-renewal-startup-rehearsal)
    shift
    exec python3 -B "$HERE/production/deployment/renewal_startup_rehearsal.py" "$@"
    ;;
  hosted-renewal-credentials)
    shift
    exec python3 -B "$HERE/production/deployment/renewal_enrollment.py" "$@"
    ;;
  hosted-renewal-compatibility)
    shift
    exec python3 -B "$HERE/production/deployment/renewal_compatibility_test.py" "$@"
    ;;
  hosted-renewal-policy)
    shift
    exec python3 -B "$HERE/production/deployment/renewal_coordinator.py" "$@"
    ;;
  hosted-renewal-self-test)
    test "$#" -eq 1
    REPO="$(cd -- "$HERE/../../.." && pwd -P)"
    node --test "$REPO/apps/zoebuild/scripts/zoebuild-hosted-renewal-service.test.cjs" "$REPO/apps/zoebuild/scripts/zoebuild-worker-platform-identity.test.cjs"
    (cd "$HERE/publish-control" && python3 -B -m unittest production_runtime_test production_gateway_test hosted_application_http_test gateway_redirect_transition_test)
    python3 -B "$HERE/production/deployment/hosting_upgrade.py" self-test
    python3 -B "$HERE/production/deployment/renewal_enrollment.py" self-test
    python3 -B "$HERE/production/deployment/renewal_control_transition_test.py"
    python3 -B "$HERE/production/deployment/renewal_owner_transition_test.py"
    python3 -B "$HERE/production/deployment/renewal_web_proof_test.py"
    python3 -B "$HERE/production/deployment/renewal_coordinator_test.py"
    python3 -B "$HERE/production/deployment/renewal_gateway_transition_test.py"
    exec python3 -B "$HERE/production/package-hosting.py" --self-test
    ;;
  hosting-bundle)
    shift
    exec python3 -B "$HERE/production/package-hosting.py" --self-test "$@"
    ;;
  hosting-resource-self-test)
    test "$#" -eq 1
    (cd "$HERE/publish-control" && python3 -B -m unittest production_runtime_test production_gateway_test hosted_application_http_test gateway_redirect_transition_test)
    python3 -B "$HERE/production/deployment/hosting_upgrade.py" self-test
    exec python3 -B "$HERE/production/package-hosting.py" --self-test
    ;;
  cloudflare-edge-self-test)
    test "$#" -eq 1
    node --test "$HERE/ingress-signer/signer-core.test.mjs" "$HERE/cloudflare-edge/preview-worker.test.mjs" "$HERE/ingress-signer/admission-gate.test.mjs"
    (cd "$HERE/cloudflare-edge" && python3 -B -m unittest preview_origin_enrollment_test publication_hostname_status_test)
    python3 -B "$HERE/cloudflare-edge/pages_preview_package.py" self-test
    python3 -B "$HERE/cloudflare-edge/preview_transport_canary.py" self-test
    python3 -B "$HERE/cloudflare-edge/preflight.py" --self-test
    python3 -B "$HERE/cloudflare-edge/publication_canary.py" self-test
    python3 -B "$HERE/cloudflare-edge/tunnel_connector.py" self-test
    exec python3 -B "$HERE/cloudflare-edge/origin_integration.py" --self-test
    ;;
  cloudflare-tunnel-install|cloudflare-tunnel-status|cloudflare-tunnel-resume)
    ACTION="${1#cloudflare-tunnel-}"
    shift
    exec python3 -B "$HERE/cloudflare-edge/tunnel_connector.py" "$ACTION" "$@"
    ;;
  cloudflare-origin-transport-install|cloudflare-origin-transport-status)
    ACTION="${1#cloudflare-origin-transport-}"
    shift
    exec python3 -B "$HERE/cloudflare-edge/origin_integration.py" --transport "$ACTION" "$@"
    ;;
  cloudflare-publication-key-generate|cloudflare-publication-key-stage)
    ACTION="${1#cloudflare-}"
    shift
    exec python3 -B "$HERE/cloudflare-edge/origin_integration.py" "--$ACTION" "$@"
    ;;
  cloudflare-origin-inventory)
    shift
    exec python3 -B "$HERE/cloudflare-edge/origin_integration.py" "$@"
    ;;
  cloudflare-publication-exact)
    shift
    exec python3 -B "$HERE/cloudflare-edge/publication_canary.py" "$@"
    ;;
  cloudflare-preview-origin)
    shift
    exec python3 -B "$HERE/cloudflare-edge/preview_origin_enrollment.py" "$@"
    ;;
  cloudflare-pages-provision-self-test)
    test "$#" -eq 1
    python3 -B "$HERE/cloudflare-edge/pages_preview_package.py" check-runtime-template
    exec node --test "$HERE/../../../apps/zoebuild/scripts/zoebuild-pages-provision-core.test.mjs"
    ;;
  live-web-search-self-test)
    test "$#" -eq 1
    exec pnpm --dir "$HERE/../../.." --filter @zoeskoul/zoeai exec node --import tsx --test "$HERE/../../../apps/zoebuild/scripts/zoebuild-public-web-search.test.mjs"
    ;;
  cloudflare-pages-canary-self-test)
    test "$#" -eq 1
    exec node --test "$HERE/../../../apps/zoebuild/scripts/zoebuild-pages-canary.test.mjs"
    ;;
  cloudflare-pages-canary)
    shift
    exec node "$HERE/../../../apps/zoebuild/scripts/zoebuild-pages-canary.mjs" "$@"
    ;;
  cloudflare-pages-preview)
    shift
    exec python3 -B "$HERE/cloudflare-edge/pages_preview_package.py" "$@"
    ;;
  cloudflare-preview-canary)
    shift
    exec python3 -B "$HERE/cloudflare-edge/preview_transport_canary.py" "$@"
    ;;
  cloudflare-edge-preflight)
    shift
    exec python3 -B "$HERE/cloudflare-edge/preflight.py" "$@"
    ;;
  self-test)
    test "$#" -eq 1
    python3 -B "$HERE/production/deployment/release_build_test.py"
    bash "$HERE/deploy.sh" cloudflare-edge-self-test
    ;;
  deployment-self-test)
    test "$#" -eq 1
    python3 -B "$HERE/production/deployment/preview_resource_preflight.py" self-test
    exec python3 -B "$HERE/production/deployment/deploy.py" self-test
    ;;
  release-build-self-test)
    shift
    test "$#" -eq 0
    exec python3 -B "$HERE/production/deployment/release_build_test.py"
    ;;
esac
exec python3 -B "$HERE/production/deployment/deploy.py" "$@"
