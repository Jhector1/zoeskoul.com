# ZoeStorage V1H1 independent review corrections

**Local acceptance passed for the affected selections. Production activation is unapproved.** The candidate remains on feature/zoestorage-v1. The package's COMMIT file, history.txt and both bundle heads identify the final revision. SHA256SUMS covers the release materials. Use v1h1.bundle from df726f5a940b6b60a021cb49b3dbbcb9d052d957 or changes.bundle from a51a11155aa015449f1ac570275622f698d21d52. Source excludes the existing environment-file patterns and legacy binary SQL archive. No migration was added or edited.

## Independent findings

Before editing, the feature worktree was clean at the required df726f5a940b revision. All 46 prior release entries and 218 migration checksums passed. A changed gateway after remote activation raised STORAGE_UNRECONCILED_PLAN. The CI search and both scheduled repository checks returned false. See independent-review.txt for the recorded findings and corrected checks.

| Finding | Corrected path | Evidence |
| --- | --- | --- |
| Successor refused | Existing deploy.sh storage command, shared deployment.lock and journal | Four consecutive generations with injected stop, readiness, client and final verification failures. Fresh challenges, rejection of stale predecessors, remote reversal, independent Mail change, interrupted rollback, reservation cancellation, recover and legacy controls passed. |
| Missing CI image | build-images.yml, workspace selector, storage-candidate.py | Direct and transitive image selection, frozen closure, exact main job, attempt and image evidence tests passed. Live workflow execution is outstanding. |
| Missing retention tracks | Web housekeeper and existing image_retention.py | Completed head consumed by the scheduled reader. Both repositories recognized. Simulated inventory, registry, refresh and non-force removal passed. |

Read [cutover.md](cutover.md) for approval, credentials and recovery, [retention.md](retention.md) for the actual scheduled policy, [security.md](security.md) for trust boundaries and [hosting.md](hosting.md) for ZoeHosting. Earlier test accounting remains in [acceptance-v1g.md](acceptance-v1g.md). The historical shared-suite baseline failures and unrelated external gates were neither reclassified nor counted as H1 passes. Learning, Student, Teacher and curriculum were left untouched.

## Affected verification

| Selection | Passed | Other outcomes |
| --- | ---: | --- |
| Deployment controller discovery | 574 | Three skips out of 577. First tenant passed separately on PG18, leaving two Linux-only checks. Includes 15 storage methods and the canonical full Mail Compose case. |
| Canonical housekeeper | 52 | No skips. Nine image retention self-test groups also passed. |
| CI scripts | 27 | 10 selector, 2 storage candidate, 8 coordinated and 7 Accounts. |
| ZoeStorage | 33 | No skips. |
| ZoeBuild | 5,453 | 51 gated in the default run. |
| ZoeMail | 127 | 23 gated in the default run. |
| ZoeAI with isolated PostgreSQL | 81 | All 39 tests skipped by the ordinary run executed in the PG harness. |
| R2 adapter | 41 | Synthetic provider. |
| Isolated managed binary | 48 | Includes accounting and application integration. |
| Isolated billing and hosted domain | 37 | 35 ledger, inventory and policy cases plus 2 domain and renewal cases. |
| Isolated standalone database journal | 1 | Supported local rehearsal mode with a fresh private PG18 fixture. |
| PG17 current schema | 18 | All 218 migrations verified. |

No test in these completed selections failed. The five application and adapter rows total 5,735 passes. The 104 isolated database cases include separately selected gates and must not be added to claim a distinct full-suite total. The two outstanding controller cases require a root-owned Linux fixture and the Linux x86_64 two-listener kernel harness. No new product-wide or platform-wide certification is claimed.

Node 22.23.1 and pnpm 10.33 ran the package checks. ZoeStorage, both storage packages, Build, AI and Mail typechecks passed. Offline frozen production installation and imports passed. The smoke program ran against the local Node process with the host user substituted for the image UID. It rejected unsafe file permissions, shared secrets and the wrong DB role, then listened and returned 503 without the database. Compose rendering used the standalone binary. Engine, registry, privileged host and workflow calls were simulated or checked offline.

PG17.12 verified the full fresh ledger. PG18.3 restored a nonempty 206-migration baseline, applied the current schema twice, checked schema parity, rehearsed interrupted adoption and repeated adoption, restarted and passed 100 conservation checks. The real read-only controller dispatch query accepted a clear snapshot and rejected unresolved evidence. The synthetic service exercised lost acknowledgements, delayed completion, process kill, late writes, concurrent same-key deletes, archived project deletion cursor, publication pins, restricted grants and Mail inventory. Both bootstrap and staging ledger self-tests passed.

Six paired mixed workloads used unchanged limits. Median run AI p99 was 97.118 ms for the candidate and 109.486 ms for the checkpoint. The candidate was slower in two pairs and the worst batches had larger event-loop delays. [Qualification](qualification.md) records the confounders and raw reports. Keep a controlled Linux and provider run open.

## Remaining acceptance gates

1. After separate owner approval, verify a clean main commit, build and inspect real linux/amd64 images, verify the exact CI artifact, base and rollback digests and qualify the mixed-version cohort. No image was built or published here.
2. Rehearse on an isolated Docker host with the installed root-owned controllers, effective mounts, private peers, role restrictions, 204 readiness, maintenance controls, multiple releases, restoration, rollback and a real scheduled retention run. Verify disposable registry availability and refusal paths. A pre-H1 unsealed journal requires separate reconciliation. No existing V1G production deployment was assumed.
3. Verify real bucket isolation and IAM, provider uncertainty, delayed completion, deletion safety, independent restore evidence and tail latency under the approved limits. Reclamation defaults off. Never treat synthetic reports as operator qualification.
4. Preserve prior product gates, including the existing Mail database-major policy and separately authorized provider and customer scenarios. No production SSH, database access, R2 modification, merge, push or deployment was performed.

## Reproduction

Run each scripts/ci/test-*.py directly. Use unittest discovery with the *_test.py pattern in the deployment directory and run housekeeper_test plus the image_retention.py self-test in zoe-infra/production. Provide the standalone Compose and Caddy binaries for render tests. Use the dedicated disposable first-tenant harness separately. Use the guarded workspace package tests, scripts/zoeai/postgres.sh, scripts/zoestorage/rehearse.sh, scripts/zoestorage/closure.sh and the isolated database harnesses recorded in the prior report. The disposable SQL harnesses must run against their own synthetic fixtures. Recompute the paired statistics with scripts/zoestorage/latency.py. Package only a clean feature tip using scripts/zoestorage/release.sh.
