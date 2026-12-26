# V16d.2 platform redirect and independent renewal

**Operator only. No live verification or activation has occurred.** The commands below are a conditional procedure for a later approved window. The plan contacts both hosts. Activation fences application services and makes durable changes. Keep this work separate from preview rollout. Run from the repository root in Bash on clean, verified main after integration. Obtain separate authorization for host access, the listener switch, any owner settings changes, and the renewal transaction.

## Diagnose before changing anything

The supplied first response for the platform root was 200 without Location. The nested path returned a relative 307 ending in `&q=`. The www custom hostname reached the apex. These observations establish a missing platform redirect. They do not identify the live controller digest or prove what the independent owner signed.

The direct platform ingress and authenticated custom-domain edge must reach the same committed grant resolver in `publish-control/production_gateway.py`. A legacy direct listener can serve the application even with a correct grant. A corrected listener also serves the application if its grant lacks the platform source. Replacing Web, private authority, worker and Runner via the image-only path leaves both the systemd listener and `zoebuild-web-zoebuild-hosted-renewal-1` in place. The worker can temporarily renew while ownership is fenced. The independent service can replace those grants again after handoff.

1. Save the signed main build receipts and candidate manifests, current and rollback digests, both hosts' deployment journals, independent service image and container identity, approved renewal enrollment archive and runtime policy, active controller receipt, preflight snapshots, unit and forced-command hashes. Keep these private. Stop for any unconfirmed switch, pending recovery, stale proof, missing rollback artifact or incompatible reader ACL. Do not infer the hosted project ID from the preview incident.
2. Identify the published project from the active reservation. Cross-check owner, deployment, operation, fence, source, artifact, object and snapshot hashes against the committed route. Require the independent marker, fresh grants and matching Web/Infra coverage. Confirm both hostnames are ready with valid TLS and currently belong to this same project. Check the current DNS and ingress path without editing them. Capture the first-hop probes below before and after each transition.
3. Compare stored rules, primary, effective projection and two successive signed grants. Require the platform reservation `myriam-du-mornee.sites.zoebuild.test` and `www.myriamdumornee.com` each targeting `myriamdumornee.com` using kind `project`. The apex must serve. The same-project kind appends the original path and query. The unrelated `external` kind intentionally drops them. Never add application redirects, proxy rewrites, DNS changes or manual grant edits.
4. Check the deployment ledger for the completed domain migration `20261220130000_zoebuild_domain_redirects`, restricted reader permissions, storage migration and matching application schema. This path includes no migration. Verify `ZOEBUILD_CUSTOM_DOMAINS_ENABLED=1` and `ZOEBUILD_HOSTED_DOMAIN_REDIRECTS_ENABLED=1` in the reviewed environments. A missing original enrollment, an unsupported database-backed route, or a drifted policy requires a separate reviewed transition. Never repurpose the V15.3 recovery command.

## A. Switch the occupied listener first if it is still on the exact V15.6 closure

Do this **before** changing leases or replacing the V16d.1 images. If the target is already active, require its completed receipt and skip the switch. If another gateway already supports this behavior, verify its accepted pins and active control before using the normal retained-policy path. Do not replay this transition.

The dedicated mode requires main revision `46e55e1eba281b552c9151d6d7ec45577d1d40a2` for the running Web application and Runner, both immutable refs in the original build receipt and matching registry labels. It also requires the reviewed Vite toolchain overlay, exact independent owner from `fast_hosting_upgrade.live_renewal` at revision `0165a2c5ff5b98ddc73d6904a7d1d52c45bbc38f`, unchanged service identity, one occupied static runtime, and the original policy and route coverage pinned in `renewal_gateway_transition.occupied_successor`. The logs cannot establish these facts. A mismatch blocks this procedure. Preserve the observed evidence for a new predecessor review. Do not rewrite any pins.

| Required evidence | Value |
|---|---|
| Prior directory | `/opt/zoebuild-hosting-fff84ef3ea579e10` |
| Target directory | `/opt/zoebuild-hosting-b9253bc9c121dd06` |
| Only changed controller file | `production_gateway.py` at `7d2a1316589e75e7a480a5b835af38a9b7c2586508e284a072f2c4ff02b81a7c` |
| Offline archive SHA-256 in this rehearsal | `982e2e60946dd4fd1f33d6915e9fc7a31491973cabefe469050d6681c712e077` |
| Separately reviewed platform-redirect predecessor route coverage | `0e8da486d62cb917a23a6512ff4be06feae517f42f4b58e7bba58dfb9ca460e5` |

The 2026-12-26 two-host observation showed the same deployment, independent renewal container and route coverage across two fresh grant observations; the historical checksum did not match even with the platform rule removed. The new exact platform-only predecessor pin does not change older V15.5/V15.6 guards. The observation is not activation authorization. Recheck the exact live state in the plan, original enrollment and retained-policy receipts, and require independent operator approval before activation.

The normal package includes other candidate changes. This mode uses the historical manifest plus the single reviewed gateway file. It retains existing hostname limits, branding, runtime and grant validation. No database, signer, customer container or application image change is authorized by the switch.

```bash
set -euo pipefail
umask 077
D=zoe-infra/hosts/zoebuild/deploy.sh
P=zoe-infra/hosts/zoebuild/production/deployment
F=zoe-infra/hosts/zoebuild/production/fast-rollout/fast_hosting_upgrade.py
BASE=46e55e1eba281b552c9151d6d7ec45577d1d40a2
test "$(git branch --show-current)" = main
test -z "$(git status --porcelain)"
git merge-base --is-ancestor "$BASE" HEAD
python3 -B "$P/../package-hosting.py" --occupied-platform-redirect --self-test
python3 -B "$F" --repo "$PWD" --revision "$BASE" --platform-redirect --plan
```

Compare every plan component against the approved inventory and fresh renewal proof. Rehearse the Linux listener switch and forward recovery on a matching isolated host first. Record `HOSTING_FAST_PLAN_SHA256` as `PLAN_SHA`. With separate approval and traffic drained, close preview admission and confirm no preview or worker operation depends on the temporary loss of the private authority. The command fences Web, worker and authority while keeping the independent renewer active.

```bash
python3 -B "$F" --repo "$PWD" --revision "$BASE" --platform-redirect \
  --deploy --plan-sha "${PLAN_SHA:?reviewed plan required}" --accept-forward-recovery
```

Require `HOSTING_FAST_UPGRADE=PASS`, Web journal `reopened`, Infra journal `controller-passed`, same customer inventory, drained temporary listener, both controlled commands on the new path, prior mode 0600, current mode 0644, fresh grants following revocation and original application health. Recheck private authority before reopening admission. Securely retain the Infra `controller-receipt.json` beside the path reported in `HOSTING_FAST_JOURNAL`. Verify its hash against the operator's private copy. Any ambiguous failure after intent is forward recovery only. Preserve both journals and the independent owner. Never retry a switch blindly or manually reopen partially fenced services.

## B. Reconcile retained routes and replace the independent renewal image

1. With the gateway receipt secured, compare the two projections before replacing the owner. Through the authenticated project Domains settings verify the primary apex. If corrections are necessary, use only the approved same-origin owner operation `POST /api/build/projects/<verified-id>/custom-domain`. Re-read after every change. The exact bodies below show the order for a paired site missing those settings. Skip rows already correct. Reconfiguring the primary can remove an explicit platform rule. Keep www and platform as separate sources. The reconcile operation refreshes provider state, so use only with approval.

```json
{"action":"reconcile"}
{"action":"configure","hostname":"myriamdumornee.com","redirectEnabled":false}
{"action":"redirect","hostname":"www.myriamdumornee.com","destination":"myriamdumornee.com"}
{"action":"redirect","hostname":"myriam-du-mornee.zoebuild.site","destination":"myriamdumornee.com"}
```

2. Verify fresh committed grants from the old owner. Settings may show an inferred rule even if the older owner needs explicit storage. Check actual grant coverage, including aliases, branding and every deployment identity. If the old owner cannot converge, stop before handoff. The coordinator requires exact coverage. Do not edit a grant, clear the journal, bypass the guard or let a fallback worker lose ownership during an incomplete switch.
3. Use the original approved runtime policy JSON from the matching paired receipts as `PRIOR_POLICY`, the **original enrollment** bundle as `PINNED_BUNDLE`, the verified new controller receipt as `SWITCH_RECEIPT`, and an unused private output path as `REFRESH_POLICY`. The receipt option derives the application policy using `release_prepare.application_policy` and checks the occupied predecessor, unit, key transition and unchanged deployment inventory before binding the new pins. It does not create a historical activation receipt. Require all intervening manual image and controller journals to match both hosts. For an already reconciled compatible policy with the correct enrolled pins, use the original `--refresh-retained` form without the receipt option. Never relabel an unrelated historical policy.

```bash
python3 -B "$P/renewal_coordinator.py" --refresh-retained \
  --policy "${PRIOR_POLICY:?}" --platform-redirect-receipt "${SWITCH_RECEIPT:?}" \
  --bundle "${PINNED_BUNDLE:?}" --output "${REFRESH_POLICY:?}"
```

4. Select a **distinct** reviewed, clean main release SHA and immutable application digest containing the corrected projection and matching applied Prisma schema. Verify that the independent service will change digest and revision. Use the paired application transaction below. Its application image includes Web, worker, private authority and the restricted renewal entrypoint. Keep the existing compatible Runner for this transaction. Rehearse on an isolated restore and verify all preflight evidence. Do not add a Runner, pending migration, shared Web, ACL, signer or hosting replacement to the refresh.

```bash
common=("$P/release-v1.json" --release-sha "${RELEASE_SHA:?}" --app-image "${APP_IMAGE:?}" --runtime-policy "$REFRESH_POLICY")
bash "$D" update-stage "${common[@]}"
# Use the returned Web stage pin. There is no Runner image stage.
bash "$D" update-prepare "${common[@]}" --web-stage-sha "${WEB_STAGE_SHA:?}"
# Both hosts must approve preparation.
pins=(--web-prepare-sha "${WEB_PREPARE_SHA:?}" --infra-prepare-sha "${INFRA_PREPARE_SHA:?}")
bash "$D" update-bind "${common[@]}" "${pins[@]}"
bound=("${common[@]}" "${pins[@]}" --coordinator-sha "${COORDINATOR_SHA:?}")
bash "$D" update-status "${bound[@]}"
```

Require `paired-refresh`, matching restricted ACL contracts with redirects enabled, the retained signer, actual controller closure and revoked predecessors, unchanged live route coverage and successful candidate `--hosted-grants-check`. Verify rollback images and backup, reader health and access to recovery before activation. With explicit maintenance and custom-domain authorization only, use the same bound inputs.

```bash
bash "$D" update-activate "${bound[@]}" --confirm-maintenance --confirm-custom-domains --accept-no-auto-rollback
bash "$D" update-status "${bound[@]}"
```

Require positive worker coverage before replacement, restricted standby on the reviewed digest and revision, independent handback, a new service container ID, fresh grants across at least two full renewals and a terminal paired receipt. Keep the old digest until rollback and retention proofs pass. If interrupted, use status on this exact transaction and the applicable coordinated recovery procedure. Preserve the last proven renewer, never issue a second activation on an unknown outcome. Retain the accepted new policy and receipts for the next application release. No manual database, role, SSH key, image or cache cleanup.

## C. First-hop acceptance

Use an authorized external probe without credentials, redirects or browser cache. Repeat after renewal and after the separate preview rollout.

```bash
for source in myriam-du-mornee.zoebuild.site www.myriamdumornee.com; do
  for path in / '/about?test=1' '/nested/page?q=1%202&x=2'; do
    curl --silent --show-error --max-time 15 --path-as-is -D - -o /dev/null "https://$source$path"
    curl --silent --show-error --max-time 15 --path-as-is --head "https://$source$path"
  done
done
curl --silent --show-error --max-time 15 -D - -o /dev/null https://myriamdumornee.com/
```

Both methods must return 307 and exactly one absolute Location of `https://myriamdumornee.com` followed by the unchanged path and query. In particular require `https://myriamdumornee.com/` and `https://myriamdumornee.com/about?test=1`. A relative URL, added `q=`, an application 200 on the platform host, a loop or an unexpected second hop fails acceptance. Verify destination TLS and customer content. Exercise missing grants, mutations, upgrades, primary changes and revocation only on controlled fixtures.
