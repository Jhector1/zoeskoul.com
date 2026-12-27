# ZoeBuild V16d.3g release and recovery

**Source candidate only.** The owner reports V16d.3e in production. The local main baseline is the built, inactive V16d.3f. Upgrade directly from 3e to a reviewed 3g main commit. No database migration, registry rewrite, renewal, enrollment, new service or change of provider is required. No production access, image build, rollout, payment or live model call was performed for this patch.

## What authorizes a request

1. The application and generation worker resolve the exact operation from the same read-only publication. The private authority retains the same mount. Legacy schema 1 selects only `openai/gpt-6-luna`. Schema 2 maps `freePlan`, `paidPlan`, `freeEdit`, `paidEdit` and `conversation` to an explicit provider/model or null. No automatic failover. A new provider needs a supported transport, enforced limits, receipt validation and approved terms before selection.
2. The resolver checks the immutable price ID, effective dates, exact rate categories, conversion and markup, provider capabilities, token ceilings, allowed endpoint, region, tier, credentials and result writer. Transport and receipt checks still enforce cache and reasoning accounting. The existing per-operation bounds can only narrow the published limits. Invalid model entries fail independently. An unreadable or malformed envelope, bad global budget or missing shared keys can affect multiple routes.
3. The wallet transaction checks idempotency, funding scope, balances, spending restrictions, current authorization and any daily limit before a new hold. The meter binds the provider request, rechecks model, limits, revision, budget configuration and stops before dispatch, verifies actual usage, persists the priced receipt and journals results. It settles against the attempt's original prices and conversion. Ambiguous outcomes stay held for reconciliation. A stop cannot recall an already dispatched call. Do not retry uncertain spending with a new key.
4. Checkout, verified payment funding, refunds, reversals, manual changes, preview, publication, hosted apps, OJ/Vite policy and media retain their own controls. Default platform-funded chat stays independent. Only an explicitly configured reviewed conversation follows the registry. This release does not turn on standalone credit packs or DeepSeek.

Removed the weekly administrative deadline, recurring evidence checks, enrollment and remote verification gates, degraded windows and their accounting, renewal tool and both timer/service pairs. Archived approval references can remain in place. UI availability and protected diagnostics use current financial and operational checks. The aggregate expiry field now represents a genuine contractual end or null. A failing route need not make every operation unavailable.

### Compatibility and configuration

- Keep `/opt/zoeskoul/secrets/zoebuild-billing-approval` bound read-only at `/run/zoebuild-billing-approval` on all consumers and preflight. The directory and regular `current.json` must be root-owned, readable by the service, with no group/other writes or symlinks. File size is limited to 64 KiB. Preserve existing provider and journal keys, including old decryption keys, database identity, authenticated monitoring, payment and platform settings. No new environment variables.
- Schema 1 keeps its exact terms, identifiers, 272,000 input and 16,384 output ceilings and original evidence. Dates must parse. Price observations and capability verification must be consistent and nonfuture. Age has no maximum. Old duplicate rate matrices must agree. Schema 2 may omit the duplicate `priceReviews[].rates` and use only the immutable catalog. A real `effectiveUntil` is exclusive. Absent an end, valid terms remain usable until superseded or disabled.
- Preserve incident records, previous `blocked-<approvalSha256>` markers and model stops. Prior unresolved verification outcomes remain restricted. An unavailable documentation source alone imposes no restriction. Check external incident records too. The parser cannot infer incidents absent from the publication or host markers.
- Optional top-level `dailyTextBudgetUsdNano` is a positive decimal **string** of up to 18 digits. Omission keeps the existing wallet, project and account controls without imposing a new global cap. No amount was chosen for production. This cap covers all canonical metered text reservations across wallets, support, plans, models and revisions. It excludes platform-funded chat and media. It counts each original maximum converted back through its recorded markup and rounded up to nano-USD on the UTC reservation day. Settlement, release or refund does not replenish this risk budget. A new day starts at 00:00 UTC. This measures admitted risk, not actual provider invoicing or lifetime unresolved exposure.
- When configured, one PostgreSQL transaction advisory lock serializes new admissions. A fresh database clock and READ COMMITTED aggregate cover the same UTC day across `zb-v1-price-%` rows. Unavailable accounting closes affected admission. Readiness is advisory. Retain these rows and measure query cost and lock wait at production volume before setting a cap. The uncapped path skips the shared lock and scan. Drain metered jobs before adding, removing or changing the cap so no older process admits outside it.

## Local verification

| Evidence | Result and boundary |
| --- | --- |
| Focused authorization and metering | 113 passed. A subsequent registry and credits run passed 37. Historical schema 1 in 2031, no enrollment, simulated unreachable docs with zero request-path fetches, all four free/paid plan and edit paths, reservation before dispatch, pinned pricing, journal, replay, uncertain holds, invalid prices, provider isolation, stops and supersession. Provider, ledger and journal calls mocked in the four-path fixture. Real meter priced simulated usage at 132,000 nano-USD. |
| Checkout and credit independence | 55 tests passed with both API keys blank. Local catalog, presentation and route tests with fixtures. No Stripe transaction. |
| PostgreSQL 18 | Two tests passed in an isolated local Unix-socket cluster with synthetic tables, Prisma and real ledger calls. Six contenders for one wallet unit produced one hold and five insufficient-credit refusals. Two concurrent duplicates shared one hold. With two earlier holds counted, ten wallets across revisions produced two more holds and eight budget refusals at 20,000 nano-USD. Four ledger entries, eight untouched lots. Working preview integration also passed. |
| Broad tests | ZoeBuild source 5,305 passed, 50 skipped. Shared AI, credits, billing and routing 491 passed, 30 skipped. Runner 1,012 passed. Imported compatibility 5 passed including local fixture builds. Counts overlap focused runs. Opt-in acceptance suites are separate. |
| Tooling | 30 Node preflight/catalog/worker checks, 16 development ledger/economics script tests, 13 simulated worker preflights, 4 offline rollout tests and 4 offline pricing monitor tests passed. Both application and platform-server typechecks and isolated local Next.js build passed. |
| Compatibility and audit | Offline candidate validator accepted synthetic 3e schema 1 and 2 records with aged reviews and the optional cap, rejected tampered pricing. Source audit passed. The separate commercial activation check remained blocked with missing local live configuration and pack allowlist. No new product activation. No Prisma schema or migration delta from 3e. |

These checks establish code behavior with fixtures. They do not measure live provider billing, monitor coverage of current pages, Stripe fulfillment, actual customer records, or deployed availability. No production data was read or transformed. Verify live continuity below.

## Owner-controlled direct rollout

All commands below are for an authorized operator. The release build publishes images. Even rollout `--plan` contacts production. Keep the operator shell variables for the entire change. Stop on a mismatch, an unapproved component change or an unresolved financial incident affecting the proposed release.

### 1. Verify and build on the release workstation

Only after the owner reviews and integrates these files into clean, published main. Use Bash from the repository root with the established GitHub and deployment identities. Preserve the existing release receipts, manifests and images. The shared ledger delta is outside the app-only allowlist. This procedure selects the receipt-matched Runner, Shared Web, ingress signer, private authority, editor and generation worker. Shared Web and active sessions may be interrupted. The hosted runtime and hosted renewal service are excluded. Review the complete 3e delta, including inherited 3f changes. No Learning, Student or Teacher development is needed.

```bash
set -euo pipefail
OLD=b10fec3fbfdc15346855ad993044e29de2aff8fd
BASE=zoe-infra/hosts/zoebuild/production
R="$BASE/fast-rollout/fast_app_rollout.py"
STATE="$(git rev-parse --git-common-dir)/zoebuild-release-build"
NEW="$(git rev-parse HEAD)"
check_main() {
  test "$(git branch --show-current)" = main
  test -z "$(git status --porcelain)"
  test "$NEW" = "$(git rev-parse HEAD)"
  test "$NEW" = "$(git ls-remote origin refs/heads/main | cut -f1)"
}
check_main
test "$NEW" != b20b43ccb3d9753fb8ea0a722df613bc05dea608
git cat-file -e "$NEW:V16D3G-RELEASE.md"
git merge-base --is-ancestor "$OLD" "$NEW"
git diff --exit-code "$OLD" "$NEW" -- packages/db/prisma
git diff --name-status "$OLD" "$NEW"
test -s "$STATE/$OLD.json"
test -s "$STATE/$OLD.candidate-manifest.json"
```

After confirming scope and the prior receipt, build and inspect both image sets. Record the printed NEW and APP values for the Web host.

```bash
check_main
python3 -B "$BASE/deployment/release_build.py" --branch main --revision "$NEW" --with-signer --with-web --with-runner
python3 -B - "$STATE" "$OLD" "$NEW" <<'PY'
import json, sys
from pathlib import Path
for revision in sys.argv[2:]:
    receipt = json.loads((Path(sys.argv[1])/(revision+'.json')).read_bytes())
    assert receipt['revision']==revision and receipt['phase']=='built' and receipt['branch']=='main'
    print('revision', revision)
    for key in ('app_image','runner_image','web_image','signer_image'):
        print(key, receipt[key])
print('NEW='+revision)
print('APP='+receipt['app_image'])
PY
python3 -B "$R" --plan --platform-images --revision "$OLD"
python3 -B "$R" --plan --platform-images --revision "$NEW"
```

The local 3e and 3f receipt/manifest pairs passed offline validation. The retained **3e** app reference is `ghcr.io/jhector1/zoeskoul-zoebuild@sha256:425aa2f1f79009ef8f915b31c6b05c9beeb6d1ebe2a1e514207a37b081ead6ee`. Check all four prior digests and revision labels against the running services and verify rollback image availability before proceeding. If the live set differs, stop and establish the actual baseline first. Keep the old receipt and candidate manifest together.

### 2. Protect the baseline and run preflight

Use an exclusive operator maintenance window. Capture an independently verified recoverable database backup, balances, ledger and payment totals, current holds, in-flight IDs, result key IDs, checkpoint references and protected configuration via existing operations tooling. Freeze unrelated config changes. Preserve evidence and root-only archives. Avoid logging secrets. Run these Bash commands on Web from the existing production Compose directory containing `deploy-zoebuild.sh` and its env files. Paste only the two non-secret values from step 1 into the prompts.

```bash
set -euo pipefail
read -r -p 'Reviewed NEW SHA: ' NEW
read -r -p 'Reviewed APP digest reference: ' APP
[[ "$NEW" =~ ^[0-9a-f]{40}$ ]]
[[ "$APP" =~ ^ghcr.io/jhector1/zoeskoul-zoebuild@sha256:[0-9a-f]{64}$ ]]
REGDIR=/opt/zoeskoul/secrets/zoebuild-billing-approval
for unit in zoebuild-approval-expiry zoebuild-approval-verification; do
  if systemctl cat "$unit.timer" >/dev/null 2>&1; then
    sudo systemctl disable --now "$unit.timer"
  fi
  if systemctl is-active --quiet "$unit.service"; then
    echo "Wait for $unit.service to finish before continuing"
    exit 1
  fi
done
ARCHIVE="$(sudo mktemp -d /var/lib/zoebuild-deploy/billing-before-XXXXXXXX)"
sudo cp -a "$REGDIR" "$ARCHIVE/registry"
printf 'Protected snapshot %s\n' "$ARCHIVE"
sudo sha256sum "$REGDIR/current.json" "$ARCHIVE/registry/current.json"
inspect_release() {
  for c in "$@"; do
    sudo docker inspect --format '{{.Name}} {{.Config.Image}} {{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}' "$c"
    sudo docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}} {{json .RepoDigests}}' "$(sudo docker inspect --format '{{.Image}}' "$c")"
  done
}
inspect_release zoeskoul-web zoebuild-web-zoebuild-ingress-signer-1 zoebuild-web-zoebuild-private-authority-1 zoebuild-web-zoebuild-1 zoebuild-web-zoebuild-generation-worker-1
sudo docker pull --platform linux/amd64 "$APP"
sudo bash deploy-zoebuild.sh --check --native-hmr "$NEW" --worker-image-check "${APP#*@}" --release-check
```

On Infra, copy the `inspect_release` function into Bash and run `inspect_release zoebuild-runner-runner-1`. Keep the before and after outputs. Require the expected database, text policy, live catalog, worker image and `WORKER_RELEASE_CONFIGURATION_CHECK=PASS` results. No registry modifications are needed. Leave old evidence and inactive tools archived. Ensure no legacy scheduler is writing the file.

### 3. Activate only with explicit owner authorization

Close new work admission with existing traffic controls, drain queued and active jobs and protect unresolved reservations. Confirm the maintenance window covers Shared Web and Runner. The image-only tool skips workload checks, backups and migrations. Replacements are sequential, with no automatic rollback. Do not use direct Compose activation. On the release workstation run the following only after reviewing the plan.

```bash
check_main
python3 -B "$R" --deploy --platform-images --revision "$NEW"
```

Preserve the hosts' `/var/lib/zoebuild-deploy/direct-rollouts/` journals and overlays. Re-run both hosts' inspections, require the candidate digests, correct labels, running services and passing health checks. Verify worker readiness, private authority connectivity and queue recovery before admitting canary traffic. On Web, from the same shell, check all three publication hashes, the parser and protected readiness. The parser checks the document only. Runtime readiness also checks host stops and configuration.

```bash
EDITOR_CONTAINER=zoebuild-web-zoebuild-1
for c in "$EDITOR_CONTAINER" zoebuild-web-zoebuild-generation-worker-1 zoebuild-web-zoebuild-private-authority-1; do
  sudo docker exec "$c" node -e 'console.log(require("node:crypto").createHash("sha256").update(require("node:fs").readFileSync("/run/zoebuild-billing-approval/current.json")).digest("hex"))'
done
sudo docker exec "$EDITOR_CONTAINER" sh -c 'node /app/apps/zoebuild/scripts/zoebuild-billing-approval-check.cjs < /run/zoebuild-billing-approval/current.json'
billing_detail() {
  sudo docker exec "$EDITOR_CONTAINER" node -e '
    const h = new URL(process.env.ZOEBUILD_EDITOR_ORIGIN).hostname
    const secret = process.env.ZOEBUILD_ADMIN_MONITOR_SECRET
    if (!secret) process.exit(1)
    const req = require("node:http").get({
      hostname:"127.0.0.1", port:3004, path:"/api/internal/admin/readiness?scope=billing-detail",
      headers:{Host:h,"X-Forwarded-Host":h,"X-Forwarded-Proto":"https","x-zoebuild-admin-monitor-secret":secret}
    }, res => {
      if (res.statusCode !== 200) process.exit(1)
      let body = ""
      res.on("data", d => body += d)
      res.on("end", () => {
        const detail = JSON.parse(body)
        if (detail.schema !== "zoebuild.billing-detail.v2") process.exit(1)
        console.log(JSON.stringify(detail,null,2))
      })
    })
    req.on("error", () => process.exit(1))
    req.setTimeout(10000, () => req.destroy())'
}
billing_detail
```

Require all four intended metered routes ready on the expected OpenAI model and price ID, no invalid models or unexpected stops, and unchanged registry bytes. Schema 1 should have no contractual expiry. Review conversation separately. Check balances, payment totals and historical holds against the preflight snapshot, accounting for legitimate concurrent events. Keep admission limited until acceptance passes.

### 4. Live generation and editing acceptance

Only the owner or a designated operator with an approved spend limit should perform these checks. Each generation or edit may make several billable attempts. Use isolated owner test accounts with an existing free grant and verified paid funding. Avoid support bypass, customer projects, unsolicited sales and actual outages.

1. Record each account's opening available, reserved and consumed units, selected model, price revision and UTC time. Check provider account status and the protected readiness result. Leave DeepSeek inactive. Confirm an existing hosted site is healthy.
2. As the free user, create a new private app with a simple prompt such as “Build a one-page checklist titled Field Notes with three items and a completed count.” Wait for the working revision, load its preview, toggle an item and refresh. Use the AI edit action to change the title to “Field Notes Today” and add a reset button. Confirm a new revision, the intended change, a functional preview and persistence after reload.
3. Repeat in a separate project as the paid user. For both accounts capture redacted operation IDs, revision IDs and attempt IDs. Match each billable attempt to exactly one pre-dispatch reservation, provider response identity, verified usage receipt, journal and final settlement. Check model, tier, cache, output/reasoning and exact token totals against the provider. Recompute costs at the pinned revision, conversion and markup. Confirm unused units returned and no duplicate dispatch or debit on refresh. Any uncertain attempt must remain identifiable and held.
4. With a separately authorized empty test wallet verify denial before dispatch. Never reduce a real balance for testing. Check manual save, preview, existing publication and hosted health, conversation and media isolation, credit visibility and the existing subscription checkout flow up to the payment screen. Validate fulfillment, duplicate webhooks, refunds and provider failure simulations in an isolated Stripe test environment. Do not manufacture a live incident or complete a charge without separate authorization.
5. Review latency, errors, pending holds, duplicate operations, ledger deltas and queue backlog. Stop affected admission on unexpected charges, missing receipts, routing changes or recovery failures. Keep other healthy paths available. Reopen traffic only after reconciling expected changes and recording owner acceptance.

## Emergency stop and changes to terms

A confirmed incompatibility requires an operator stop. For the legacy model, in the Web shell with `REGDIR` and `billing_detail` defined above, run the following. The marker is deny-only and does not edit a price.

```bash
STOP="$REGDIR/disabled-openai-gpt-6-luna"
if ! sudo test -e "$STOP"; then
  sudo install -o root -g root -m 0644 /dev/null "$STOP"
fi
billing_detail
```

Verify affected routes report disabled. Check other providers independently. For another supported key use `disabled-<provider>-<model>`. Disable only one operation by publishing a validated schema 2 document with that route null when appropriate. The model marker covers registry-selected calls including reviewed conversation. The separate default platform chat has its own provider controls. Retain every hold and original response. After the incident is resolved and reactivation explicitly authorized, archive only the exact resolved marker outside the mount and repeat readiness and canary checks. Never remove a legacy incident block just to restore service.

**Future publications only.** Keep historical files sealed outside the mount. A changed price gets a new immutable ID using `productionPriceVersionId` with the exact provider, model, USD currency, effective start, ordered category/rate strings and optional end. Update all matching references. Do not edit the original historical revision. Use a single reviewed candidate, never downloaded rates. Drain new admissions, finish or isolate outstanding attempts, check for incidents and hold the exclusive change window across validation and publication. For a root-protected reviewed file on Web, while running 3g, use the following under separate change authorization. The temporary copy inherits the current owner, mode and ACL. Check all selected providers and service credentials separately before enabling any new route.

```bash
read -r -p 'Reviewed absolute candidate path: ' CANDIDATE
[[ "$CANDIDATE" = /* ]]
sudo test -f "$CANDIDATE"
sudo test ! -L "$CANDIDATE"
REV_ARCHIVE="$(sudo mktemp -d /var/lib/zoebuild-deploy/billing-revision-XXXXXXXX)"
sudo cp -a "$REGDIR" "$REV_ARCHIVE/before"
sudo cp -a "$CANDIDATE" "$REV_ARCHIVE/candidate.json"
sudo sha256sum "$REV_ARCHIVE/candidate.json"
sudo cat "$REV_ARCHIVE/candidate.json" | sudo docker exec -i "$EDITOR_CONTAINER" node /app/apps/zoebuild/scripts/zoebuild-billing-approval-check.cjs
```

Compare the digest to the approved candidate. Require `BILLING_APPROVAL_CANDIDATE=PASS` and independent confirmation that no stop or unresolved incident will be lost. Then publish under the same lock.

```bash
publish_snapshot() {
  local staged
  staged="$(sudo mktemp "$REGDIR/.staged-XXXXXXXX")"
  sudo cp -p "$REGDIR/current.json" "$staged"
  sudo cat "$1" | sudo tee "$staged" >/dev/null
  sudo cmp "$1" "$staged"
  sudo mv -T "$staged" "$REGDIR/current.json"
}
sudo cmp "$REV_ARCHIVE/before/current.json" "$REGDIR/current.json"
publish_snapshot "$REV_ARCHIVE/candidate.json"
billing_detail
```

Repeat the hash and preflight checks. Retain the before and after bytes. Existing holds and historical settlements are never repriced. Recovery can require an archived catalog and old result keys. Do not infer a new settlement from a changed price.

## Optional asynchronous monitoring

From the reviewed 3g Web host source directory, install the read-only script only if alerting is desired. This is independent of dispatch. Run manually first.

```bash
sudo install -D -o root -g root -m 0755 billing-approval/pricing_monitor.py /opt/zoebuild-billing-monitor/pricing_monitor.py
sudo /usr/bin/python3 -I -B /opt/zoebuild-billing-monitor/pricing_monitor.py
```

Schedule that command with the existing monitored job service and deliver stderr and failed runs to the administrator on call. For example, where root cron mail is already routed and tested, use this root crontab entry.

```cron
17 */6 * * * /usr/bin/python3 -I -B /opt/zoebuild-billing-monitor/pricing_monitor.py
```

Verify delivery using the scheduler's alert test. Exit 1 indicates a discrepancy, missing field or per-model source failure. Exit 2 indicates a monitor/registry failure. Check missed runs independently. The monitor uses the review's HTTPS source URL on allowlisted provider hosts with bounded reads, no credentials and no redirect following. It compares numeric rates and labeled limits independent of surrounding markup and whitespace. Structured sources also support transport, tier, region, cache and billing fields. Dynamic pages, unfamiliar units or ambiguous tables can produce incomplete coverage or false alerts. A clean result cannot prove every contractual term. Investigate against first-party terms. A confirmed change requires the scoped operator action above. Scrapes never overwrite pricing or change availability.

## Rollback to the verified V16d.3e images

Pause new work, drain or isolate active jobs, capture current receipts, unresolved holds, journals, registry and markers. Preserve every old decryption key, database record and image digest. Never roll back a live database to reverse this patch. If deployment stopped midway inspect each service and its direct-rollout journal before proceeding.

For this direct upgrade the file should be unchanged. On Web verify `sudo cmp "$ARCHIVE/registry/current.json" "$REGDIR/current.json"`. If it differs, stop. A later cap, compact schema 2 rates or other new terms can be incompatible with 3e. Only if separately reviewed, still safe and explicitly authorized, archive the current directory as above and use `publish_snapshot "$ARCHIVE/registry/current.json"` to restore exact approved bytes without removing any marker. Use the function definition above without running the candidate publication commands. Verify the file hash. **3e does not enforce the new budget or model marker.** Keep affected dispatch closed externally whenever a stop or financial constraint would be lost.

On the release workstation from the same clean main checkout and retained receipts, first review the rollback plan.

```bash
test "$(git branch --show-current)" = main
test -z "$(git status --porcelain)"
OLD=b10fec3fbfdc15346855ad993044e29de2aff8fd
R=zoe-infra/hosts/zoebuild/production/fast-rollout/fast_app_rollout.py
git merge-base --is-ancestor "$OLD" HEAD
python3 -B "$R" --plan --platform-images --revision "$OLD"
```

Only after explicit rollback authorization, run in the same shell.

```bash
python3 -B "$R" --deploy --platform-images --revision "$OLD"
```

Recheck the prior four digests, service health, queue, authority, balances, payment processing, manual work and hosted health. Verify original result recovery before resuming affected work. **V16d.3e reinstates the seven-day cutoff.** Its existing aged evidence may block AI again. Never fabricate dates or replay held calls. Retain a safe pause for affected paid and free dispatch until an approved forward fix passes acceptance. Do not activate 3f as an intermediate step.

## Source inventory

Relative to the inactive 3f main baseline, including this runbook. No generated build or local test artifacts are included.

- Added `V16D3G-RELEASE.md`
- Updated `apps/zoebuild/scripts/zoebuild-billing-approval-check.cjs`
- Updated `apps/zoebuild/scripts/zoebuild-commercial-preflight.test.cjs`
- Updated `apps/zoebuild/src/app/api/billing/credits/route.test.ts`
- Updated `apps/zoebuild/src/app/api/billing/credits/route.ts`
- Updated `apps/zoebuild/src/lib/build/E16C4D6_PUBLISHED_PRICE_REVIEW.md`
- Updated `apps/zoebuild/src/lib/build/E16C4D9_PRODUCTION_BILLING_READINESS.md`
- Removed `apps/zoebuild/src/lib/build/billingApprovalHealth.test.ts`
- Removed `apps/zoebuild/src/lib/build/billingApprovalHealth.ts`
- Updated `apps/zoebuild/src/lib/build/billingReadinessDetail.ts`
- Removed `apps/zoebuild/src/lib/build/billingVerification.ts`
- Added `apps/zoebuild/src/lib/build/dailyTextBudget.postgres.acceptance.test.ts`
- Updated `apps/zoebuild/src/lib/build/meteredAiJsonExecution.ts`
- Updated `apps/zoebuild/src/lib/build/productionAiBillingReadiness.test.ts`
- Updated `apps/zoebuild/src/lib/build/productionAiBillingReadiness.ts`
- Updated `apps/zoebuild/src/lib/build/productionAiBillingRegistry.test.ts`
- Updated `apps/zoebuild/src/lib/build/productionAiBillingRegistry.ts`
- Updated `apps/zoebuild/src/lib/build/realProviderLedger.postgres.acceptance.test.ts`
- Updated `apps/zoebuild/src/lib/build/reviewedAiBillingRegistry.ts`
- Removed `apps/zoebuild/src/lib/build/textExposure.postgres.acceptance.test.ts`
- Updated `apps/zoebuild/src/lib/build/v1LocalProjectTextBilling.test.ts`
- Updated `apps/zoebuild/src/lib/build/zoeBillingDiagnostic.ts`
- Updated `apps/zoebuild/src/lib/build/zoeProductionBillingGate.ts`
- Updated `packages/db/scripts/check-zoe-ai-billing-activation.mjs`
- Updated `packages/db/scripts/check-zoebuild-real-provider-ledger-v12j11b.unit.test.mjs`
- Updated `packages/db/scripts/review-zoe-billing-economics-v12j24.mjs`
- Updated `packages/db/scripts/review-zoe-billing-economics-v12j24.unit.test.mjs`
- Updated `packages/db/scripts/run-zoebuild-real-provider-ledger-dev-v12j11b.mjs`
- Updated `packages/db/scripts/zoebuild-v12k11d-billing-source-audit.mjs`
- Updated `packages/platform-server/src/ai-credits/aiCreditLedger.ts`
- Added `packages/platform-server/src/ai-credits/dailyTextBudget.test.ts`
- Removed `packages/platform-server/src/ai-credits/textExposure.test.ts`
- Updated `zoe-infra/hosts/web/ZOEBUILD_DEPLOYMENT.md`
- Removed `zoe-infra/hosts/web/billing-approval/approval.py`
- Removed `zoe-infra/hosts/web/billing-approval/approval_test.py`
- Added `zoe-infra/hosts/web/billing-approval/pricing_monitor.py`
- Added `zoe-infra/hosts/web/billing-approval/pricing_monitor_test.py`
- Removed `zoe-infra/hosts/web/billing-approval/zoebuild-approval-expiry.service`
- Removed `zoe-infra/hosts/web/billing-approval/zoebuild-approval-expiry.timer`
- Removed `zoe-infra/hosts/web/billing-approval/zoebuild-approval-verification.service`
- Removed `zoe-infra/hosts/web/billing-approval/zoebuild-approval-verification.timer`
