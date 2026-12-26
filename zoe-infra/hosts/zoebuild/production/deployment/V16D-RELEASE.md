# ZoeBuild V16d.1 local release review

Local changes on main against `3cac1c34d0da09d84a7a4b30df5927c8f425a56a`. This document grants no authority. No production access, SSH, push, image creation, service restart, migration, activation, DNS change or eviction occurred. Live status and the deployed revision of each component are unknown.

## V16d.1 admission and recovery

**Local verification only.** The authority protocol, controller tests and database rehearsals passed in isolation. The independent renewal image, occupied route coverage and gateway on the actual hosts still need operator verification. The two shared renderer failures reproduce on the unchanged baseline.

* Before any private workspace write, the single preview registry requests admission for block-rounded source and binary files, directory slack and one generated workspace budget (64 MiB). A private install must increase that same hold before the installer runs. The increment is the supported dependency envelope of 640 MiB plus 60,000 × 4 KiB allocation slack. A verified cache hit skips this increment. Read-only shared mounts and runtime images are excluded. HMR reserves changed writes plus generated output. Host disk, memory, execution slots, installer policy and headroom checks remain separate.
* Holds, resizing and inventory run in owner order. The database account lock serializes aggregate preview reservations with other allocations. Failed resizing preserves the prior hold. Readiness and update commit require a measured result. The live lease takes over the hold. Unconfirmed teardown keeps a quarantined lease, and a failed scan cannot release the last recorded bytes. A complete inventory may retire a crashed Runner's pending hold only after orphan cleanup and journal reconciliation have finished and the new listener is available.
* A null measurement for a possible retained resource blocks growth. A first project with no previous project or pending preview evidence initializes empty under the owner lock. Existing owners, including archived projects and missing account rows, are reconciled by the current generation worker. It scans up to four owners per batch with a ten-second minimum between scans. Archived sessions count after ownership verification and stay hidden from active project controls. Failed reads retain the last verified amounts. A list refresh compares the prior observation under lock, and stale or out-of-order reports cannot replace newer holds. Database journals in transition or updated since a sample require reconciliation.
* **Sampling limits.** A positive preview charge or hold and database resources require a fresh observation within 15 minutes for further growth. A verified empty preview stays empty until admission. An unavailable initial measurement or expired sample shows incomplete coverage and hides free capacity. The known subtotal still includes prior charges. The 15-minute freshness interval and prospective byte budgets are conservative implementation choices. A large backlog, degraded measurement service or host clock skew can temporarily block growth. Review worker cadence against the live owner population. A write already running can grow between samples. Ledger preauthorization does not set a kernel filesystem or SQL write limit.
* The store inspects all containers on the dedicated Docker socket, including stopped or unlabelled survivors, before reclaiming a dependency directory. A bind to the path, a parent or a descendant prevents removal. Inspection failure preserves the layer. The process-local lease and verification pins remain active during that check. This assumes the existing single writer and identical Runner and rootless Docker workspace paths. Real filesystem tests covered interruption before and after rename. Docker inventory and mounted references were simulated. No live Docker daemon or Linux fs-verity check was used.

## Findings and behavior

| Area | Finding in baseline | Change and verification boundary |
| --- | --- | --- |
| Files | Full IDE committed an upload intent and immutable source binding in private R2. Files parsed source inventory but displayed catalog rows. Native originals could have no such row. | Save and inventory reconcile verified managed originals by ID, owner, project, key, hash, length and version. Missing historical entries use the committed intent and matching immutable revision. Creating metadata needs no R2 copy or new charge. Serializable retries handle races. The existing catalog supplies search, folder pagination, selection, batch actions, preview and download. Manual and assistant changes reuse project refresh. |
| Organization and safety | Link identity and organization used different authorities. Treating the new catalog row as another original could cause ambiguity and double charging. | Files names and folders live in catalog metadata. Code paths remain under source revision control. A matching managed projection and intent represent one original. Native replacement, trash, restore and deletion retain source/version and journal checks. An in-use or recovery-pinned object cannot be purged. Embedded legacy source bytes remain viewable/downloadable through source delivery and editable in Code. They have no separate physical object to delete. No synthetic Code folder. |
| Domains | Previously, a primary or apex/www pairing did not reliably produce a platform-source redirect in the signed grant. A prior application-only rollout also left gateway control and the separate renewal owner untouched. | Settings, route projection and renewal use the effective same-project primary from admitted, DNS-verified, HTTPS-ready hosts under the existing capability. Recompute on change, removal and rollback. An unavailable selected host produces no inferred redirect. Reject chains, invalid names and foreign platform destinations. Keep the existing up-to-48-hour DNS notice. The gateway owns the 307. No application redirect shim. The specific live site's cause remains unconfirmed. |
| Address bar | File-route recognition, presentation and navigation filtered templates without concrete values and lost parameter and history information. | The existing catalog reads saved file routes and workspace changes, omits groups and pathless layouts, collapses equivalent templates and preserves named segments. Shared navigation renders `[id]`, `[[lang]]` and `[..._splat]`, encodes supplied segments and keeps search, fragments and iframe navigation synchronized. Discovery follows supported file declarations. Arbitrary routes constructed only at runtime cannot be inferred. |
| Runner | The 86,400,000 ms TTL produced a rejected lookup without a lease. Startup accepted only a hit or miss and repeatedly failed before installation. | Verified hits reuse the lease. Explicit expiry, corruption and misses use the trusted frozen install, verification and exclusive publication path. Preserve active lease and verification protection, recovery journals and existing mount, quota and integrity controls. Storage failure logs reason and remediation, retries up to three lookups and refuses readiness on persistent failure. Disk, permission and mount failures still require operator repair. |
| Account usage | The allowance, native ledger and retained inventory covered different resources. Execution slots had no actual workspace byte measurement. Publication object size differs from compiled file lengths. | One account lock and reservation system applies the retained inventory floor, deduplicates managed media, keeps trash and variants, includes retained logical revisions, checkpoints, manifests and artifact files, accounts for verified serialized bundles and adds measured preview and database usage. No entitlement changes. Production admission is automatic. Local admission tests opt in with `ZOEBUILD_RETAINED_STORAGE_ADMISSION=1`. |
| Preview controls | Ownership and stop already existed in Runner. Manage storage had no session inventory or cleanup controls. | Reuse the owner session API, exact preview ID, actor and project checks. Show active and total retained counts, project, state, execution limit and bytes. Stop and eligible inactive deletion share teardown. Failed cleanup retains the charge. Refresh without a page reload. Explicit project chat commands are `List previews` and `Stop preview <id>`. Authorized support uses the same scoped operation. |
| Preserved boundaries | Authentication, disabled capabilities and image retention are independent release constraints. | No change to production sign-in or central Accounts authority. Ordinary and standalone functional testing, AI browser debugging and autonomous functional repair stay disabled. Shared remote preview code is used by ZoeBuild. No Learning, Student or Teacher feature work. |

### Accounting and validation limits

* Runner temporarily holds writes, measures allocated blocks with host `du -skx` outside container mounts and sends monotone owner snapshots through private authority. Hard links within a workspace count once. Shared images and dependency mounts are excluded. Physically separate workspace copies use real space. The measurement assumes the existing single reconciled Runner authority. Confirm the target image has compatible `du`, workspace boundaries and clock synchronization.
* Usage is sampled. The existing worker revisits charged previews, hosted artifacts and owned databases in batches. Opening storage and refreshing previews also refresh observations. Missing measurements show as unavailable and cannot release prior charges. Until first reconciliation or after external growth, the known total may be incomplete. Ledger admission serializes participating allocations. It does not impose continuous filesystem or PostgreSQL write quotas on processes already running.
* Published object holds survive ambiguous writes. Retry or verify the exact key and readback before settlement. Historical reconciliation can identify objects referenced by retained records and fenced operations. Unreferenced bucket orphans need independent evidence. Never infer reclamation from a failed request. Confirm a baseline inventory on rollout, including unresolved holds, before relying on remaining capacity.
* PostgreSQL integration used disposable local databases, simulated private object transport and test identities. Filesystem tests used temporary directories. Startup isolation, Linux fs-verity, real rootless Docker mounts, provider behavior, deployed multi-service recovery and live customer traffic were not exercised. The Chromium test used intercepted test origins and the real address component and iframe bridge with a simulated parent. It did not enable any in-product browser capability. Full end-to-end AI, administrator, live media and live DNS flows remain unverified.

## Schema and release scope

Apply the existing Prisma migration `packages/db/prisma/migrations/20261226140000_zoebuild_account_storage_measurements/migration.sql` once through the release controller, after rehearsal and separate authorization. SHA-256 is `dd32ee654f2cd92807366c4bd1f6e4d8d7441b17d1fea3221bef9119697fbe1e`. The only new migration adds nullable `previewBytes`, `previewPendingBytes`, `previewObservedAt`, `applicationDatabaseBytes` and `applicationObservedAt` on `PlatformResourceAccount`, with a nonnegative byte constraint. Null means unobserved. Review lock duration for the constraint scan. No new ledger, renewal grants or identity changes.

The controller pins the exact single appended migration, validates inventory and rehearses column types and constraint. The internal migration route retains its historical name `redirect-migration`. Account storage has no redirect contract or ACL transition. Mixed, changed or unreviewed migration inventories must stop. Do not replay a completed schema or reuse an incompatible receipt.

Build the complete coordinated migration scope from one verified clean main revision. Record all immutable GHCR digests and previous known-good digests. No candidate has been built or signed in this worktree.

| Manifest key | Consumers |
| --- | --- |
| app_image | zoebuild, zoebuild-generation-worker, zoebuild-private-authority. The independent zoebuild-hosted-renewal process also needs the fixed application code through its own reviewed handoff. |
| runner_image | runner |
| signer_image | zoebuild-ingress-signer |
| web_image | zoeskoul-web shared image |
| hosted_runtime_image | occupied hosted runtime |

Gateway/control code is a pinned controller closure with its own receipt. Rebuilding an application image does not replace it. Accounts is outside this scope.

## Operator procedure for a later authorized window

Read [the canonical release instructions](README.md) alongside the live receipts. The commands in this section were **not run**. They can contact external systems. They are not local tests.

1. Review the changed-file list and outstanding test failures. Integrate approved work on main. Verify clean status, linear history, branch protection, main push workflows including external Pages triggers, exact migration SHA, lockfile, prior image digests and rollback artifacts. Review `bash zoe-infra/hosts/zoebuild/deploy.sh release-build --auto --review-only`. This can fetch Git state and write private receipts. Resolve all source or test drift before continuing.
2. With explicit build and preflight authorization use `bash zoe-infra/hosts/zoebuild/deploy.sh release-build --auto --candidate-only --preflight`. This can commit, push, dispatch CI and inspect hosts. Verify the five-image manifest against CI, registry, service identities and the actual database migration ledger. Verify customer runtime, database and route lease coverage, eligible topology, rollback and backup restore, publication fences, drains, locks and operator recovery access. Stop on any unrecognized predecessor or unsupported mixed transition.
3. Use `bash zoe-infra/hosts/zoebuild/deploy.sh release-status` for local receipt status and `bash zoe-infra/hosts/zoebuild/deploy.sh release --resume` for permitted preparation or recovery of the exact transaction. Rehearse on an isolated restore, stage the hosted rehearsal, and review schema-only authorization separately. Confirm terminal cross-host schema receipts before starting new readers. Revalidate the prepared manifest after any change. Never resubmit ambiguous work.
4. Review the hosting conditions below. The later operator-only activation entrypoint is `bash zoe-infra/hosts/zoebuild/deploy.sh release --activate --accept-no-auto-rollback`. It requires explicit owner authorization for the reviewed maintenance transaction and all controller gates. Preserve the old digest set, database backup, signed receipts, journals and recovery instructions. On failure use status and the approved coordinated recovery path. Do not reverse the additive schema or discard leases during application rollback.
5. After health and cross-host identity proofs, use only guarded image retention. Keep current and one previous rollback image per logical service. Verify exact GHCR recovery, actual container consumers, shared IDs, in-flight candidates, pending receipts and recovery journals before eviction. Defer if protected references conflict. Never force prune, delete customer artifacts, remove shared execution dependencies or reclaim live workspaces to meet image limits.

### Required order for V16d.1

1. Before approving a maintenance window, classify the live gateway, renewal owner, domain feature switches, signed routes and customer databases. Verify a supported independent renewal handoff or an existing compatible image. If neither can be proved, hold release approval. Review the complete five-image set and current plus rollback digest inventory. Do not use the fast direct application path.
2. Rehearse and authorize only the pinned account-storage migration under the existing maintenance fence. Verify the applied checksum, fields, constraint, backup and receipts before the new Prisma readers run. Keep the old compatible services until cutover. No second migration is needed.
3. Drain ingress, stop public writes and close Runner admission. Retain signed renewal coverage, drain operations and previews, and prove teardown. Keep the candidate Runner closed while it recovers containers, workspaces, sockets and journals, verifies or rebuilds the registered layer and reaches readiness. Warmup uses only trusted registry data and needs no private owner callback.
4. In `application_update_activation.routine_web_finish` start and health-check the candidate private authority before the remote open phase. It retains the old saved-source operation. In `routine_infra_run`, the selected Runner must execute the authenticated v1 read-only storage probe through the existing authority URL before `runner_admission.change_gate` creates the open marker. The probe reads all five migrated fields. Require the `runner-storage-authority-verified` event for the selected container. The old authority, an unavailable database or a generic health reply must keep admission closed. Each subsequent storage mutation requires acknowledgment of its exact observation. No permissive mixed-version fallback.
5. Verify the opening receipt, then resume the generation worker and Web through the coordinator. Confirm a worker pass for legacy owners, pending bytes, stale holds and archived cleanup. Check a cold private install, a shared-layer hit, simultaneous near-limit starts and a stop followed by measured reclamation. Keep unavailable resources blocked until verified. During recovery close admission before changing authority or Runner versions. Restore the previously verified pair together and leave the additive schema in place.
6. Verify the independent renewal digest and gateway using the separate review below. Do not mark redirect delivery complete based on an application rollout or a healthy process alone. Recheck rollback image availability and run only guarded retention after the coordinator proves health.

### Independent renewal procedure

The default five-image coordinator retains independent renewal. A prior owner running old grant code must be replaced by the existing renewal coordinator. For a static occupied installation with an already enrolled redirect gateway, V16d.1 accepts the existing paired refresh with the exact retained redirect pins. It verifies the redirect-enabled contracts on both images and uses the enrolled control entrypoint. It rejects ACL changes, unverified pins, simultaneous controller replacement, database rollout or an unproved route delta. The reviewed policy file limit is 16 KiB only for this three-inventory refresh. Other policies retain 4 KiB.

* Derive the retained application policy from the accepted receipt with `release_prepare.application_policy`. Preserve the approved signer, gateway closure, restricted renewal profile, compatibility evidence and domain switches. Prepare a separate clean main application candidate containing the corrected policy and matching the applied Prisma schema. Use a distinct reviewed transaction and immutable receipt. Never overwrite a previous transaction.
* Use the original compatible hosting bundle pinned by the enrollment evidence. The following is a later **operator-only** preparation template. The inputs are actual reviewed paths, digests and receipts. Stage and prepare can touch hosts. No values have been inferred from production.

```bash
D=zoe-infra/hosts/zoebuild/deploy.sh
P=zoe-infra/hosts/zoebuild/production/deployment
python3 -B "$P/renewal_coordinator.py" --refresh-retained --policy "$RETAINED_POLICY" --bundle "$PINNED_BUNDLE" --output "$REFRESH_POLICY"
common=("$BASELINE_MANIFEST" --release-sha "$RELEASE_SHA" --app-image "$APP_IMAGE" --runtime-policy "$REFRESH_POLICY")
bash "$D" update-stage "${common[@]}"
bash "$D" update-prepare "${common[@]}" --web-stage-sha "$WEB_STAGE_SHA"
pins=(--web-prepare-sha "$WEB_PREPARE_SHA" --infra-prepare-sha "$INFRA_PREPARE_SHA")
bash "$D" update-bind "${common[@]}" "${pins[@]}"
bash "$D" update-status "${common[@]}" "${pins[@]}" --coordinator-sha "$COORDINATOR_SHA"
```

* Verify exact current and candidate route coverage, worker fallback, restricted credentials and ACL parity before authorizing the replacement. The existing `update-activate` uses the same arguments as status plus explicit `--confirm-maintenance --accept-no-auto-rollback --confirm-custom-domains`. The worker must prove renewal before replacing the independent service. Verify standby, switch back to independent ownership, and require fresh signed grants, container ID, image digest and revision across a full cycle.
* If the corrected projection differs from occupied grants, the exact coverage guard stops the refresh. Reconcile approved redirects through the existing domain operation and re-review both projections before retrying. A database-backed or unsupported topology requires its own reviewed coverage-preserving transition. The static refresh must never be forced through that gate. No live topology, approval or owner replacement is implied here.

### Hosting and domain acceptance

* First prove the enrolled controller and gateway closure hashes, serving and renewal revisions, restricted reader grants, customer domain state, TLS/DNS readiness, primary, effective signed grant and its expiry. Check the active route points at the correct project and deployment. A missing signed rule and a gateway ignoring a signed rule are different failures. The supplied platform hostname was not contacted.
* A stale independent renewal service can overwrite corrected leases. Require the preceding handoff evidence. Keep all policy pins and use only the reviewed environment.
* For a legacy gateway use the existing occupied-host `renewal_coordinator.py` handoff and journaled `renewal_gateway_transition.py` upgrade, with exact predecessor, signed controller closure, rollback bundle and route proofs. If the original redirect transition is genuinely pending, separately rehearse `20261220130000_zoebuild_domain_redirects`, verify restricted column-only reader access and before/after contracts, prior renewal continuity, gateway compatibility and candidate owner startup before transferring responsibility. Never replay a completed transition. The version-specific fast hosting upgrade is bound to its predecessor and cannot substitute for a general upgrade.
* Verify coordinated `ZOEBUILD_CUSTOM_DOMAINS_ENABLED=1` and `ZOEBUILD_HOSTED_DOMAIN_REDIRECTS_ENABLED=1` on Web, generation worker and independent renewal through the reviewed policy. Verify no gap in signed runtime routes or customer database leases. Use only approved matching transitions for the observed topology.
* After operator activation, inspect the initial GET and HEAD responses without following redirects for `https://myriam-du-mornee.zoebuild.site/nested/page?q=1%202`. Expect 307 and exactly `https://<verified-primary>/nested/page?q=1%202`. Confirm a single hop, valid destination TLS and expected customer content. Verify the root, no redirect without an eligible primary, rejection of foreign and looping targets, non-GET/HEAD and WebSocket safeguards, primary changes, removal and rollback on a controlled fixture. Recheck across a complete renewal. Confirm storage, Files, authenticated owner isolation, preview teardown and warmup after expiry in an appropriate isolated environment before sign-off.

## V16d.1 local verification

Final runs are listed below. Results overlap. The PostgreSQL journal rejected an invalid early test fixture. The corrected fixture creates the required disposable vault references and uses provisioning before ready. No database guard was relaxed. A Runner test fixture type was narrowed to the source fields used by the estimator and the affected typechecks passed on rerun. The offline hosting package SHA-256 was `3461cf6ea45c91f4b1ae68562db8df7f21335fe494878cba50d6aee52ec511b9`. This local package is not an enrolled production pin.

```bash
# All three typechecks passed
pnpm --filter @zoeskoul/platform-server --filter @zoeskoul/runner --filter @zoeskoul/zoebuild --workspace-concurrency=2 --no-bail run typecheck

# Final integration fixture recheck passed
pnpm --filter @zoeskoul/zoebuild typecheck

# 84 passed
pnpm --filter @zoeskoul/runner exec vitest run src/services/build/previewWorkspaceStorage.test.ts src/services/build/previewDependencyLayerStore.test.ts src/services/build/registeredFullStackStartupWarmup.test.ts src/services/build/tanstackSavedSourceAuthorityClient.test.ts src/services/docker/runnerReaper.test.ts --maxWorkers=3

# 44 passed
pnpm --filter @zoeskoul/zoebuild exec vitest run preview-sessions/route.test.ts preview-source-authority/route.test.ts managedBinaryResource.test.ts nativeStorageDisplay.test.ts createBuildProject --maxWorkers=3

# 1,797 passed, 1 skipped
pnpm --filter @zoeskoul/runner test --maxWorkers=3

# 5,199 passed, 44 skipped in the full run before the additional disposable-only integration case
pnpm --filter @zoeskoul/zoebuild test --maxWorkers=3

# 510 passed, 29 skipped including isolated-only tests
pnpm exec vitest run packages/platform-server/src/billing packages/platform-server/src/auth packages/build-application/src packages/build-contracts/src packages/learner-workspace/src/runner/remoteWebPreview --maxWorkers=3

# 32 billing and 2 renewal privilege and domain tests passed
node scripts/run-isolated-billing-postgres.mjs --fresh-local --pg-bin=/usr/local/opt/postgresql@18/bin packages/platform-server/src/billing/platformBuilderCommercialPolicy.test.ts packages/platform-server/src/billing/platformBuilderPaidPeriod.test.ts apps/zoebuild/src/lib/build/hostedCustomDomainPairs.postgres.acceptance.test.ts apps/zoebuild/src/lib/build/hostedRenewalPrivileges.postgres.acceptance.test.ts

# 44 passed, including the final legacy owner restart test with simulated Runner transport
node scripts/run-isolated-billing-postgres.mjs --fresh-local --pg-bin=/usr/local/opt/postgresql@18/bin --managed-binary

# 31 passed
node --experimental-strip-types --test apps/zoebuild/scripts/zoebuild-worker-continuation-boundary.test.mjs apps/zoebuild/scripts/zoebuild-worker-platform-identity.test.cjs apps/zoebuild/scripts/zoebuild-private-authority-drain.test.cjs apps/zoebuild/scripts/zoebuild-hosted-renewal-service.test.cjs

# Compiled and passed runtime smoke
pnpm --filter @zoeskoul/runner build

# Compiled probe passed all three loopback cases
node apps/runner/scripts/smoke-preview-storage-authority.mjs

# Next production-mode build passed
pnpm --filter @zoeskoul/zoebuild build

# 97, 9, 14, 5, 45 and 32 cases completed, one skipped in the last group. All 14 hosting source files verified
bash zoe-infra/hosts/zoebuild/deploy.sh hosted-renewal-self-test

# Local recovery, activation, protocol and marker simulations passed
bash zoe-infra/hosts/zoebuild/deploy.sh deployment-self-test

# 63 passed
bash zoe-infra/hosts/zoebuild/deploy.sh release-build-self-test

# 55 passed
bash zoe-infra/hosts/zoebuild/deploy.sh release-automation-self-test

# 18 passed
bash zoe-infra/hosts/zoebuild/deploy.sh release-preflight-self-test

# 22 passed
bash zoe-infra/hosts/zoebuild/deploy.sh release-prepare-self-test

# 30 passed
bash zoe-infra/hosts/zoebuild/deploy.sh release-stage-hosted-self-test

# 24 passed
python3 -B zoe-infra/hosts/zoebuild/production/deployment/release_additive_migration_test.py

# 8 self-test groups passed with simulated Docker
python3 -B zoe-infra/production/image_retention.py --self-test

# Pinned migration hash unchanged
shasum -a 256 packages/db/prisma/migrations/20261226140000_zoebuild_account_storage_measurements/migration.sql

# Passed
git diff --check
```

### Baseline comparison

The following uses the actual renderer tests and all inspected source inputs from the supplied commit in a temporary directory. Both the archived run and the working copy yielded **4 passes and the identical 2 failures**. The renderer assertions and Learning sources remain unchanged. Run in a shell where both expected nonzero test exits can be inspected.

```bash
base=3cac1c34d0da09d84a7a4b30df5927c8f425a56a
dir=$(mktemp -d /private/tmp/zb-renderer.XXXXXXXX)
src=packages/learner-workspace/src/runner
tests=("$src/components/WebPreview.browserChrome.source.test.ts" "$src/components/WebPreview.console.source.test.ts")
inputs=("$src/CodeRunner.tsx" "$src/components/WebPreview.tsx" "$src/components/WebConsole.tsx" "$src/components/OutputSurface.tsx" apps/web/src/components/code/runner/components/WebPreview.tsx apps/student/src/legacy-web/components/code/runner/components)
git diff --exit-code "$base" -- "${tests[@]}" "${inputs[@]}" || exit 2
git archive "$base" -- "${tests[@]}" "${inputs[@]}" | tar -x -C "$dir"
ln -s "$PWD/node_modules" "$dir/node_modules"
(cd "$dir" && ./node_modules/.bin/vitest run "${tests[@]}")
pnpm exec vitest run "${tests[@]}"
```

## Earlier V16d verification record

Run individually from the repository root with installed workspace dependencies. Commands below omit log redirection. Counts overlap across suites. The local environment used Node 22.23.1, PostgreSQL 18 and cached Chromium. Loopback tests require permission to bind local sockets. Initial sandbox listener failures were rerun with loopback access. These deployment self-tests use local fixtures and simulations.

```bash
# Client generated using a dummy local URL
DATABASE_URL=postgresql://localhost:1/local_codegen pnpm --filter @zoeskoul/db prisma:generate

# DB build passed
pnpm --filter @zoeskoul/db build

# Resource bindings passed
pnpm --filter @zoeskoul/build-contracts policy:check

# Contracts build passed
pnpm --filter @zoeskoul/build-contracts build

# Application build passed
pnpm --filter @zoeskoul/build-application build

# All six typechecks passed
pnpm --filter @zoeskoul/db --filter @zoeskoul/build-contracts --filter @zoeskoul/build-application --filter @zoeskoul/platform-server --filter @zoeskoul/runner --filter @zoeskoul/zoebuild --workspace-concurrency=2 --no-bail run typecheck

# ZoeBuild recheck passed
pnpm --filter @zoeskoul/zoebuild typecheck

# Runner build and runtime smoke passed
pnpm --filter @zoeskoul/runner build

# Next webpack production-mode build passed
pnpm --filter @zoeskoul/zoebuild build

# 5,196 passed, 44 skipped
pnpm --filter @zoeskoul/zoebuild test --maxWorkers=3

# 1,789 passed, 1 skipped
pnpm --filter @zoeskoul/runner test --maxWorkers=3

# 510 passed, 28 skipped
pnpm exec vitest run packages/platform-server/src/billing packages/platform-server/src/auth packages/build-application/src packages/build-contracts/src packages/learner-workspace/src/runner/remoteWebPreview --maxWorkers=3

# 787 passed, 28 skipped, 2 failed as detailed below
pnpm exec vitest run packages/platform-server/src/billing packages/platform-server/src/auth packages/build-application/src packages/build-contracts/src packages/learner-workspace/src/runner --maxWorkers=3

# 31 passed
node --experimental-strip-types --test apps/zoebuild/scripts/zoebuild-worker-continuation-boundary.test.mjs apps/zoebuild/scripts/zoebuild-worker-platform-identity.test.cjs apps/zoebuild/scripts/zoebuild-private-authority-drain.test.cjs apps/zoebuild/scripts/zoebuild-hosted-renewal-service.test.cjs

# 1 Chromium navigation test passed
CHROMIUM_PATH="$HOME/Library/Caches/ms-playwright/chromium_headless_shell-1259/chrome-headless-shell-mac-x64/chrome-headless-shell" node apps/zoebuild/scripts/preview-address-browser.test.cjs

# 43 managed binary integration tests passed
node scripts/run-isolated-billing-postgres.mjs --fresh-local --pg-bin=/usr/local/opt/postgresql@18/bin --managed-binary

# 31 billing tests and 2 restricted renewal and domain tests passed
node scripts/run-isolated-billing-postgres.mjs --fresh-local --pg-bin=/usr/local/opt/postgresql@18/bin packages/platform-server/src/billing/platformBuilderCommercialPolicy.test.ts packages/platform-server/src/billing/platformBuilderPaidPeriod.test.ts apps/zoebuild/src/lib/build/hostedCustomDomainPairs.postgres.acceptance.test.ts apps/zoebuild/src/lib/build/hostedRenewalPrivileges.postgres.acceptance.test.ts

# Policy and 22 source bindings passed
node --experimental-strip-types scripts/check-zoebuild-hosting-policy.mjs --check

# 5 passed
node --experimental-strip-types --test scripts/check-zoebuild-hosting-policy.test.mjs

# 10 passed
node --test scripts/isolated-billing-cluster.test.mjs

# 11 passed
node --experimental-strip-types --test apps/zoebuild/scripts/zoebuild-seo-image-autosave.test.mjs

# 5 passed
pnpm exec vitest run packages/learner-workspace/src/lib/ide/ideProductConfig.test.ts

# 13 passed
pnpm --dir apps/web exec vitest run builder-capabilities/route.test.ts

# Web typecheck passed
pnpm --dir apps/web typecheck

# 50 passed
pnpm --dir apps/admin exec vitest run src

# Admin typecheck passed
pnpm --dir apps/admin typecheck

# 63 passed
pnpm --filter @zoeskoul/build-executor-contracts test

# 49 passed
pnpm --filter @zoeskoul/build-preparation test

# 21 passed
pnpm --dir packages/lesson-renderer test

# Lesson renderer typecheck passed
pnpm --dir packages/lesson-renderer typecheck

# 97 passed plus upgrade and packaging checks
bash zoe-infra/hosts/zoebuild/deploy.sh hosting-resource-self-test

# 42 Node and 21 Python passed plus edge self-tests
bash zoe-infra/hosts/zoebuild/deploy.sh cloudflare-edge-self-test

# Groups of 97, 9, 14, 5, 44, 32 completed with 1 skipped in final group
bash zoe-infra/hosts/zoebuild/deploy.sh hosted-renewal-self-test

# Local deployment and journal simulations passed
bash zoe-infra/hosts/zoebuild/deploy.sh deployment-self-test

# 63 passed with disposable Git, registry and CI fixtures
bash zoe-infra/hosts/zoebuild/deploy.sh release-build-self-test

# 18 passed
bash zoe-infra/hosts/zoebuild/deploy.sh release-preflight-self-test

# 22 passed
bash zoe-infra/hosts/zoebuild/deploy.sh release-prepare-self-test

# 55 passed
bash zoe-infra/hosts/zoebuild/deploy.sh release-automation-self-test

# 30 passed
bash zoe-infra/hosts/zoebuild/deploy.sh release-stage-hosted-self-test

# 24 passed
python3 -B zoe-infra/hosts/zoebuild/production/deployment/release_additive_migration_test.py

# 4 passed
python3 -B zoe-infra/hosts/zoebuild/production/fast-rollout/fast_app_rollout_test.py

# 14 passed
python3 -B zoe-infra/hosts/zoebuild/production/fast-rollout/fast_hosting_upgrade_test.py

# 8 retention checks passed with simulated Docker
python3 -B zoe-infra/production/image_retention.py --self-test

# Matched reviewed SHA-256
shasum -a 256 packages/db/prisma/migrations/20261226140000_zoebuild_account_storage_measurements/migration.sql

# Passed
git diff --check
```

**Two outstanding failures in the broad shared suite.** `packages/learner-workspace/src/runner/components/WebPreview.browserChrome.source.test.ts` expects literal `srcDoc={srcDoc}` despite the existing hydration guard. `WebPreview.console.source.test.ts` expects literal `sessionKey: effectiveExerciseStateKey` despite the existing explicit session-key fallback. Both test files and the inspected generic renderer, CodeRunner and OutputSurface files match the baseline. No changes were made to those assertions or Learning behavior. The narrower shared pass covers remote preview, contracts, application, billing and authentication. It does not clear these failures.

**Database rehearsal.** The isolated harness reproduced the pre-existing Tutoring migration ordering defect and used its explicit historical reconciliation path. It reported 189 migrations and an up-to-date schema. This is not evidence of a clean, uninterrupted empty database replay. The disposable clusters were stopped and dropped. Production baseline, locks, restore rehearsal and migration receipts remain to be verified by the operator.

**HTTP evidence.** The hosting suite includes `production_gateway_test.py` case `test_direct_platform_redirect_parity_and_fail_closed` with real local HTTP requests and fixture grants. Domain projection tests exercise changing and losing the selected primary and restoring it. Neither proves production routing.

## Changed files

110 paths relative to the repository root, including this review. The inventory covers V16d and V16d.1 together.

```text
apps/runner/scripts/smoke-preview-storage-authority.mjs
apps/runner/src/routes/build.previews.ownerSessions.test.ts
apps/runner/src/routes/build.previews.ownerSessions.ts
apps/runner/src/services/build/previewDependencyLayerStore.test.ts
apps/runner/src/services/build/previewDependencyLayerStore.ts
apps/runner/src/services/build/previewWorkspaceStorage.test.ts
apps/runner/src/services/build/previewWorkspaceStorage.ts
apps/runner/src/services/build/registeredFullStackStartupWarmup.test.ts
apps/runner/src/services/build/registeredFullStackStartupWarmup.ts
apps/runner/src/services/build/sharedPreviewRegistry.ts
apps/runner/src/services/build/tanstackDevelopmentPreviewUpdate.ts
apps/runner/src/services/build/tanstackPreviewDockerDriver.ts
apps/runner/src/services/build/tanstackPreviewSharedLifecycle.ts
apps/runner/src/services/build/tanstackSavedSourceAuthorityClient.test.ts
apps/runner/src/services/build/tanstackSavedSourceAuthorityClient.ts
apps/zoebuild/scripts/preview-address-browser.test.cjs
apps/zoebuild/src/app/[locale]/billing/NativeStorageInventoryDetails.tsx
apps/zoebuild/src/app/[locale]/billing/NativeStoragePanel.tsx
apps/zoebuild/src/app/[locale]/billing/PreviewStorage.tsx
apps/zoebuild/src/app/[locale]/projects/[buildProjectId]/CustomDomainSettings.tsx
apps/zoebuild/src/app/api/billing/native-storage/route.test.ts
apps/zoebuild/src/app/api/billing/native-storage/route.ts
apps/zoebuild/src/app/api/build/preview-sessions/route.test.ts
apps/zoebuild/src/app/api/build/preview-sessions/route.ts
apps/zoebuild/src/app/api/build/projects/[buildProjectId]/media/[assetId]/route.ts
apps/zoebuild/src/app/api/build/projects/[buildProjectId]/media/route.owner.test.ts
apps/zoebuild/src/app/api/build/projects/import/route.ts
apps/zoebuild/src/app/api/internal/build/preview-source-authority/route.test.ts
apps/zoebuild/src/components/builder/DevelopmentRemoteWebPreview.tsx
apps/zoebuild/src/components/builder/ProjectMediaLibrary.tsx
apps/zoebuild/src/components/builder/projectFileManagerPresentation.owner.test.ts
apps/zoebuild/src/components/builder/projectMediaClient.ts
apps/zoebuild/src/lib/auth/supportPolicy.test.ts
apps/zoebuild/src/lib/auth/supportPolicy.ts
apps/zoebuild/src/lib/billing/nativeStorageDisplay.ts
apps/zoebuild/src/lib/build/adoptRestoredReactDependencyLock.ts
apps/zoebuild/src/lib/build/applyBuildProjectPlan.ts
apps/zoebuild/src/lib/build/controlOwnedPreviews.ts
apps/zoebuild/src/lib/build/createBuildProject.ts
apps/zoebuild/src/lib/build/hostedCustomDomain.ts
apps/zoebuild/src/lib/build/hostedDomainRedirectPolicy.ts
apps/zoebuild/src/lib/build/hostedProductionRouteGrant.test.ts
apps/zoebuild/src/lib/build/hostedProductionRouteGrant.ts
apps/zoebuild/src/lib/build/hostedPublicationCommand.ts
apps/zoebuild/src/lib/build/hostedRenewalCoverage.ts
apps/zoebuild/src/lib/build/managedBinaryApplicationIntegration.test.ts
apps/zoebuild/src/lib/build/managedBinaryPrismaPolicy.ts
apps/zoebuild/src/lib/build/managedBinaryResource.test.ts
apps/zoebuild/src/lib/build/managedBinaryResource.ts
apps/zoebuild/src/lib/build/managedBinarySourceWriter.ts
apps/zoebuild/src/lib/build/managedBinaryUploadJournal.ts
apps/zoebuild/src/lib/build/managedCatalogProjection.ts
apps/zoebuild/src/lib/build/managedImageReplacementOrganization.ts
apps/zoebuild/src/lib/build/managedOriginalAuthority.test.ts
apps/zoebuild/src/lib/build/managedOriginalAuthorityInTransaction.ts
apps/zoebuild/src/lib/build/previewOwnerSessions.ts
apps/zoebuild/src/lib/build/prismaManagedBinaryPort.ts
apps/zoebuild/src/lib/build/privateMediaTransport.ts
apps/zoebuild/src/lib/build/privateRunnerAuthority.ts
apps/zoebuild/src/lib/build/projectFileInventory.test.ts
apps/zoebuild/src/lib/build/projectFileInventory.ts
apps/zoebuild/src/lib/build/projectFileOrganizationContract.ts
apps/zoebuild/src/lib/build/quickImportImages.ts
apps/zoebuild/src/lib/build/reactDevelopmentPreviewDocumentRoot.test.ts
apps/zoebuild/src/lib/build/reactDevelopmentPreviewDocumentRoot.ts
apps/zoebuild/src/lib/build/reactPreviewDevelopmentHmrHandshake.test.ts
apps/zoebuild/src/lib/build/reactPreviewDevelopmentHmrIframeBridge.ts
apps/zoebuild/src/lib/build/reactPreviewDevelopmentNativeIframeHmr.ts
apps/zoebuild/src/lib/build/reactPreviewSourceAttestationServer.ts
apps/zoebuild/src/lib/build/readManagedBinaryRevisionInTransaction.ts
apps/zoebuild/src/lib/build/restoreHistoricalReactRevision.ts
apps/zoebuild/src/lib/build/restoreSavedReactVersion.ts
apps/zoebuild/src/lib/build/saveBuildProjectSource.ts
apps/zoebuild/src/lib/build/tanstackPreviewPageCatalog.test.ts
apps/zoebuild/src/lib/build/tanstackPreviewPageCatalog.ts
apps/zoebuild/src/lib/build/tanstackPublishArtifact.test.ts
apps/zoebuild/src/lib/build/tanstackPublishArtifact.ts
apps/zoebuild/src/lib/build/zoeAgentCheckpointStore.ts
apps/zoebuild/src/lib/build/zoeAssistantIntentService.ts
apps/zoebuild/src/lib/build/zoeGenerationSupervisor.ts
apps/zoebuild/src/lib/build/zoeGenerationWorkerLoop.test.ts
apps/zoebuild/src/lib/build/zoeGenerationWorkerLoop.ts
apps/zoebuild/src/lib/build/zoeMediaJobStore.ts
apps/zoebuild/src/lib/build/zoeProfessionalAnswer.test.ts
apps/zoebuild/tsconfig.json
packages/build-application/src/prismaBuildMediaCatalogCore.ts
packages/build-application/src/projectMediaStorage.ts
packages/build-contracts/src/mediaGeneration.ts
packages/build-contracts/src/zoebuildResourcePolicy.ts
packages/db/prisma/migrations/20261226140000_zoebuild_account_storage_measurements/migration.sql
packages/db/prisma/schema.prisma
packages/learner-workspace/src/runner/components/RemoteWebPreview.tsx
packages/learner-workspace/src/runner/remotePreview.ts
packages/platform-server/src/billing/nativeStorageReconciliation.ts
packages/platform-server/src/billing/platformBuilderPaidPeriod.test.ts
packages/platform-server/src/billing/platformResourceLedger.ts
zoe-infra/hosts/zoebuild/production/deployment/V16D-RELEASE.md
zoe-infra/hosts/zoebuild/production/deployment/activation.py
zoe-infra/hosts/zoebuild/production/deployment/application_update.py
zoe-infra/hosts/zoebuild/production/deployment/application_update_activation.py
zoe-infra/hosts/zoebuild/production/deployment/deploy.py
zoe-infra/hosts/zoebuild/production/deployment/rehearsal.py
zoe-infra/hosts/zoebuild/production/deployment/release_additive_migration_test.py
zoe-infra/hosts/zoebuild/production/deployment/release_automation.py
zoe-infra/hosts/zoebuild/production/deployment/release_build.py
zoe-infra/hosts/zoebuild/production/deployment/release_preflight.py
zoe-infra/hosts/zoebuild/production/deployment/release_prepare.py
zoe-infra/hosts/zoebuild/production/deployment/renewal_coordinator.py
zoe-infra/hosts/zoebuild/production/deployment/renewal_coordinator_test.py
zoe-infra/hosts/zoebuild/production/deployment/runner_admission.py
```
