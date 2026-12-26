# V16d.3d · Working previews and source verification

Local review on main at `93ccc2906ba2604e4d10bd709b5d32d60106006b`. This is an uncommitted implementation and acceptance report. No production access, migration, customer inspection, deployment, publication, image change or service restart was performed.

## Incident and evidence flow

The operator reported a private candidate for project `cmxy9449800050xpb2fe5rmbx` based on R11. Compilation, startup, HTTP, SSR, application health and compiled client asset probes passed. The artifact was `b875a5d27fd385c8c795fd79a6d7ca99678c933202adf9f69ae90f97bd8a597e`. The browser stage reported `BROWSER_RESOURCE_UNAVAILABLE` for `/media/21228681771e1db14a2ef1a9.jpg`, category image, stage `missing-source-asset`, artifact membership false.

In the baseline, the SSR inventory could return immediately on the first missing eager media URL, before Chromium ran. The compiled asset reader could independently deny an absent artifact member. Both paths collapsed to a failed browser smoke. The server log retained more information than the failure receipt. The web verifier could establish neither the exact failed reference nor its relation to the requested change. The background agent and reviewed writer both required positive browser evidence. Thus an unrelated missing import could prevent a revision write after a successful build. The incident report does not establish that the requested hero was present, that the old resource was optional in every context, or that the current head is still R11. Those are fresh checks.

| Existing boundary | Responsibility in this change |
| --- | --- |
| Preparation and operation policy | Registered stack profiles, exact dependency seals, canonical template repairs, actual workspace and binary deltas, database and commerce detection, media references and requested asset binding. Ambiguity keeps the stronger requirements. |
| Runner smoke and renderer | Check startup, real HTTP responses, health and assets. Inspect the SSR document, then attempt isolated rendering. The trusted artifact reader can identify a denied passive path. The renderer cannot supply the advisory receipt. |
| Result journal | Bound to actor, request ID, complete request hash and result hash. Runtime policy now incorporates the policy version, Node version, compiler selection, configured renderer identity and verification epoch. A legacy or changed runtime identity requires fresh evidence while retaining the actor and request fence. Normal result lifetime is ten minutes with independent ticket expiry. |
| Candidate receipt and feedback | Recompute artifact identity and inspect required binaries. Reject malformed or contradictory evidence. Compare reference counts in the actual prior file and candidate. Use the server policy again on retained warning evidence. A mandatory pass with incomplete browser evidence retains the original failed smoke. |
| Checkpoint, task recovery and review | Seal the exact candidate proof where eligible. The supervisor, manual review and background apply use the same verifier. Failed checks leave recoverable work private. Retry and review still require current authority. |
| Source writers | Existing initial or ordinary version fence, transaction, media bindings, accounting and task completion. Store server verification on revision metadata and, for task commits, the compact checkpoint outcome. |
| Browser and activity | Existing task watch, grouped activity, review summary, server chat receipt, post-apply receipt and history distinguish warnings. Synchronization and application readiness have separate indicators. |
| Publication | A source receipt cannot authorize release. Existing saved-source verification, database and release admission still apply independently. Working cursors have no saved source record. No changes to published release selection, rollback, hosting, domains or renewal. |

## Admission matrix

The resolver remains `operationVerificationPolicy.ts`. The shared quality contract is `v16d.3d.1`. Candidate binding uses the v6 epoch. Internal legacy state `passed` on a warning only describes mandatory admission. The explicit outcome and original browser evidence must travel together.

| Operation or evidence | Result |
| --- | --- |
| Catalog-only folder or file action | Existing access, references, ownership, ledger, atomic write and recovery. No application build. Linked changes retain their revision requirements. |
| Independent managed replacement | Require the same project, owner, base, unchanged executable files, exact selected node delta, verified before and after content, canonical MIME, valid format and reference coverage. Record media-only scope with runtime not run. Existing stronger fallback remains for mixed changes. |
| Executable, configuration, dependency, route, mixed or ambiguous changes | Require applicable source, approved dependencies, production build, runtime, HTTP, SSR, health, client assets, managed file integrity and any additional application contracts. Existing local development presentation rules stay local. |
| All applicable checks pass | `verified`. Eligible for the usual version-checked source save. Browser smoke covers only the performed checks. |
| Missing recognized passive image, video, audio or font | `saved-with-warnings` only on an eligible edit with complete mandatory evidence, absent artifact member, no admitted binding or required selection at that path, and historical source evidence. No automatic placeholder or removal. |
| Confirmed bounded renderer saturation or engine HTTP 503 during pre-creation inspection | Eligible for `saved-with-warnings` after mandatory checks. Preserve the exact diagnostic, incomplete status and trusted outage evidence where applicable. A generic unavailable code is insufficient. |
| New or increased unresolved literal reference, missing requested replacement, missing admitted bytes, invalid checksum, missing required script, compilation, startup, SSR or health failure | `verification-blocked`. Inspect the failed stage, correct the source or restore the exact approved file, then retry. |
| Access, origin, isolation, relay policy, unknown exception, hydration mismatch, failed functional plan, missing required database or commerce evidence | Block. A decorative resource cannot excuse another observed failure. No advisory exception for database-dependent or commerce-dependent candidates, explicit check plans, saved inspections or publication. |
| Base, ownership, execution, evidence or artifact mismatch | Reject the write. Preserve private work and the winning source. Re-authorize and reconcile before retry. |

The quality record includes policy, observed home and health statuses, two verified client probes, completeness false and up to 32 bounded missing-resource records. Each records canonical path, category, stage and negative membership. The verification record includes base version, snapshot and artifact hashes, verification ID and available original time, request and policy digests. Revision identity comes from the actual committed row. History projects a small summary. Older rows without evidence make no new success claim.

The source comparison uses literal canonical URLs and occurrence counts per file, including supported historical `?q=` forms. It cannot prove the business role of all dynamically computed paths. Unproven failures, moved literal references and increased counts fail closed. A renderer denial can terminate the isolated run before other visual defects are observed. Treat incomplete checks as incomplete. Browser debugging, autonomous functional repair and ordinary and standalone functional testing remain disabled.

## Working revisions and recovery

1. The existing submission and generation supervisor authorize the operation. The encrypted checkpoint retains the prompt, staged whole-file edits, reads, observations, phase, step, funding and relevant placement or dependency state. Queue acceptance alone does not imply a completed file. Version zero retains the private initial-workspace authority.
2. After a successful checkpoint write, the ordinary agent offers complete staged edits to a bounded asynchronous consumer. One job is in progress and one newer job may replace the pending job per generation slice. A preview error cannot dispatch a model call, mutate paid history or fail final verification.
3. The server checks the active execution, owner, project, base and funding. It reads the owned source, applies the canonical compatible project transformation and reviewed edits, verifies selected native media and checks import, dependency and syntax evidence. TypeScript parsing does not execute customer code. No streamed fragments enter the workspace. Existing profile caching remains keyed by source and policy. New initial locks use the existing trusted bootstrap, with in-process reuse of up to eight signed locks for five minutes and signature checks on reuse.
4. The execution row holds a latest target containing a checkpoint digest, ordered step, staged-edit digest, complete manifest digest, changed paths and large AV descriptors. It holds a separate acknowledged lease. Updates serialize on the execution row and require the exact persisted checkpoint. Identical manifests coalesce. There is no second source or revision store. A later checkpoint with identical edits can still prove the same target.
5. The authenticated task watch supplies eligible editor data. A private transport cursor in the range 1,000,000,001 through 2,147,483,647 distinguishes working batches from ordinary saved versions. It is never written to CodeProject, history, billing or publication as a committed version. The execution ID, operation, project, owner, base and manifest supply the authority. The design reserves the upper part of the preview version namespace. Projects approaching one billion committed versions and cursor exhaustion require a protocol revision before use.
6. The existing detached development transport reconstructs the exact authorized manifest, checks text and binary identities and rechecks the head after reads. Saved and working domain changes require fresh bounded admission. New eligible batches within the same execution use the existing update and HMR path. The lifecycle retains its capacity backoff, route and bridge handling, two effective slots, OJ development selection and Vite production compiler. No new listener, install policy or resource limit was introduced.
7. Browser read, HMR ticket and gateway requests require the active owner and acknowledged preview. Exact reads use the current cursor. The existing durable grant floor can follow updates on that same preview only. Earlier executions, stale exact tickets, cancellation and a competing save lose authority. Full large AV delivery through saved storage requires matching path, size and digest on the working lease and the saved binding. Replacements cannot silently stream old bytes.
8. The editor can show changed paths, checkpoint, newer work, synchronization and an observed application-ready signal. A withheld invalid batch leaves the prior eligible target selected. A render is not inferred from a file write. The owner can switch back to the committed preview or hide a version-zero draft. Recovery after a runtime failure can require new admission. No permanent copy of each previously rendered tree is held.
9. Final verification uses the existing production candidate path. Retained evidence is bounded to 30 minutes and rechecked against the server-computed owner, project, base, request, snapshot, dependency and binary identities, policy and freshness. The required public asset path and checksum contribute to the request binding. The original verification time does not renew on replay. Bump the existing verification epoch on any external toolchain or runtime change that the service cannot observe directly. An unverifiable result can require another build.
10. The source transaction rechecks authority, locks the applicable execution and applies the base-version compare-and-swap. A losing writer cannot overwrite a newer source. On success the transaction records the real next version and compacts the sealed draft. Task replay returns the existing commit outcome. On cancellation, failed storage admission, interruption or verification rejection the existing checkpoint remains recoverable subject to funding and authority checks.

### Explicit discard and isolation

The saved-draft action requests the exact checkpoint digest, asks the owner to confirm, and sends a bounded same-origin authenticated DELETE through the existing tasks API. The store locks the owned project, excludes active or queued generation and ambiguous credit reservations, rechecks the checkpoint digest and compacts only the selected incomplete encrypted payload. A discarded marker occupies the operation key and prevents replay. No source revision, project file, media, publication or paid history is deleted. Pending media, scoped database work and connector-dependent work are excluded. Ordinary Stop never performs discard.

The existing actor and effective owner checks remain in force for ordinary and support work. No role or tenant-specific policy was introduced. Browser inputs cannot specify workspace bytes or a private object key. The working source is subject to existing private execution, authenticated preview, resource, media and network controls. Metadata contains bounded evidence, not secrets or model text. The existing encrypted checkpoint, temporary execution, managed binary, preview, database and retained publication ledgers remain responsible for their respective bytes. The change adds small JSON receipts and execution metadata. No duplicate retained workspace, quota increase or cleanup of customer files was introduced.

### Database and rollback

No schema change or migration. The implementation uses existing BuildRun JSON, checkpoint columns, CodeProjectRevision metadata and the existing chat transaction. Synthetic SQL tests use temporary tables only. The prior release may reject new warning receipts or journal fields and does not understand discard markers. Drain in-flight work before a coordinated rollback. Preserve the exact pre-release image digests, encrypted checkpoints, journal, grants, publication artifacts and rollback dependencies. Let short-lived journals and grants expire through their normal lifecycle. Restore the matched prior web, generation and Runner images together. Retain new-format pending work for a compatible reader. Do not clear customer data or replay generation to make older readers accept a task.

### R11 and saved candidate recovery

* After operator approval and deployment of matching services, open the project as its authorized owner. Verify the current head and the task's base, staged files and selected hero identity. Download the private draft first if needed. Avoid submitting another prompt or discarding the task.
* Use **Resume verification** for the eligible verification-pending task. For a proposal-ready task use **Review saved proposal** or the existing authorized save. Use the established platform-only compatibility recovery only when it proves the unchanged customer source and media. A genuine competing edit requires review. No arbitrary rebase or forced promotion is supported.
* The server must re-read the selected asset and references, match its admitted format, checksum and artifact bytes, and obtain policy-compatible evidence. Legacy browser failures alone grant no permission. Retry verification can repeat a build if the prior evidence is inadequate. It need not repeat generation.
* If the old JPEG is the only proven historical passive miss and all mandatory checks pass, expect a new committed revision with an incomplete browser warning. Inspect the requested hero and history. If its binding is absent, isolation fails, or a requirement remains unproven, keep the private candidate and resolve the reported defect. Publishing remains a separate explicit action.

## Local performance and limits of measurement

The matched fixture used the registered synthetic imported catch-all application with four managed media types, restored health route and the same installed starter packages. The source path and content SHA-256 was `5a1284b632892804bbd4519a9ac7ba383f5eea0b95c85689e3e9cdc473fb5e74` in both runs. For the actual policy comparison, the harness loaded the baseline SSR media scanner from the main commit and the changed scanner, pinned **one identical compiled artifact** `48a1ae5b39e79958bef1ce522968f2211606be9fa283a1ef4ea751d0bd63e64f`, and used identical rendered HTML with an injected historical missing image `/media/archived.jpg?q=`. The HTML SHA-256 was `777c082279fb6437052d1d801b01161cc7f845cf52095145a93905b1a26309d4`. Both detected the miss. The changed path also collected evidence. One warm-up preceded 250 serial scans per implementation with console output suppressed.

| Identical input, local scanner only | Baseline | Changed |
| --- | ---: | ---: |
| Wall time per scan | 0.447 ms | 0.558 ms |
| Process CPU per scan | 1,075 µs | 829 µs |

The additional wall time was about 0.11 ms per document in this run. Process CPU includes concurrent runtime work. These measurements do not establish a production speedup or a reliable CPU change.

The following context measurements were two independent production-mode builds of the same input on this machine. Build outputs differed. The first artifact is the pinned one above. The second was `902e6ecc55ed682130a2ec565f42fd56ca2206ba1d4665d3ae24a07e662bea7d`. These are single samples with competing local work. Only the scanner rows above compare exact artifact bytes.

| Local phase | Sample 1 | Sample 2 |
| --- | ---: | ---: |
| Vite compilation | 2,369 ms | 2,561 ms |
| TypeScript | 2,724 ms | 3,295 ms |
| Node startup, home, health and four media GETs | 482 ms | 480 ms |
| Local Chromium start, navigation and visible body check | 1,646 ms | 1,594 ms |
| Decoded compiled bytes | 655,909 | 655,913 |
| Test process RSS change over full sample | +31,596,544 B | −57,163,776 B |

The browser sample used a local Playwright harness and blocked off-origin requests. Its timing excludes the production renderer relay. The HTTP sample excludes the production container, network isolation and database services. RSS was sampled in a shared process, so garbage collection and module loading prevent attribution. Artifact payload sizes are not measurements of retained storage or peak temporary disk usage.

| Requested metric still requiring instrumented acceptance | What is known locally |
| --- | --- |
| Prompt to first completed file, first visible change, first successful working render and total generation time | No live funded job. A scripted checkpoint and server-rendered synthetic page cannot measure these intervals. |
| File completion to preview synchronization and HMR latency | SQL test exercised target and acknowledgement. Mock lifecycle exercised updates. No real OJ HMR wall time. |
| Mandatory runtime, isolated browser and final promotion durations | Local partial timings above. No production admission, full isolated pipeline or end-to-end promotion latency. |
| Workspace reuse rate, transfers, container restarts and installations avoided | Lifecycle tests distinguish restart at domain boundaries from update within a working execution. No fleet counters or live container observations. |
| Duplicate model calls and builds avoided | No billable calls. Mocked warning verification plus reviewed save made one build dispatch for each exact candidate. No measured production savings. |
| CPU, memory, temporary and retained storage overhead | Local scanner CPU and process RSS above. No isolated resident-memory, quota ledger delta or peak workspace measurement. |

For acceptance, record server and browser timestamps on the same operation, checkpoint, manifest, toolchain and artifact. Pair identical source and media inputs and measure both cold and warm sessions. Include failed and deferred batches, observed bridge readiness, grants, bytes, restarts, dependency cache hits, paid ordinals and source CAS completion. Compare distributions only after repeating the same workload.

## Acceptance gaps and proposed rollout

**Hold general rollout.** Review the diff and rerun on a clean, verified main commit before building production images. This local worktree is excluded from deployment. Keep the current two effective slots, OJ 0.5.20 development and Vite production settings. Use an operator-controlled internal test first, then a limited cohort after the following gates pass.

* Verify OJ 0.5.20, Docker, HMR navigation, real browser refresh, two tabs, render readiness, capacity fairness, workspace reuse, startup failures and recovery across worker, Runner and web restarts. The local machine had no usable Docker daemon or standalone OJ executable.
* Exercise actual R2, large native media, all supported file and Trash operations, retained storage triggers, owner and support attribution, initial creation and paid recovery with real service credentials in a controlled environment. The local database exercise used a disposable schema subset. No live infrastructure or paid generation was tested.
* Verify the R11 recovery and exact hero availability before claiming incident resolution. Test a missing required script, an introduced resource, a policy violation and a changed owner or revision against the deployed services. Confirm browser warnings in the reviewed response, history and conversation.
* Prove independent publication rejection or admission on actual saved sources, immutable artifact and rollback integrity, and unchanged hosting, domain and renewal behavior. No Cloudflare Pages or live release was exercised.
* The live path currently targets ordinary registered TanStack checkpoints. Standalone database drafts, database and commerce-bound executions, pending images and unresolved dependency changes defer to their existing recovery and verification lanes. New source is limited to the existing reviewed edit contract. No new arbitrary delete or rename tool was enabled. File organization and deletion stay on their existing managed paths.
* A new execution, a saved/working transition, an incompatible dependency change or a failed HMR update can require bounded readmission. Last-good preservation is best effort. The server stores the latest complete target and lease, not a permanent render history. An already-mounted frame may remain visible while a new target is prepared. A reload during an incoherent later draft may have to wait for a new coherent batch. An application-ready signal is not a pixel-level proof of a particular edit.
* Initial signed lock acceleration is process-local. Cold processes may need trusted preparation again. Detached requests avoid shipping browser-provided workspaces, but working source reconstruction can still hydrate managed content repeatedly. Measure large-project latency, read budgets and concurrent generation load before expanding rollout.

## Local validation

Node 22.23.1, pnpm 10.33.0, macOS. Local builds used the repository's acceptance build output, `ZOEBUILD_BUILD_CHECK=1`, `NODE_ENV=production`, `NEXT_TELEMETRY_DISABLED=1`, `ZOEBUILD_PREVIEW_TOOLCHAIN=oj` and `ZOEBUILD_BUILD_TOOLCHAIN=vite`. These are process-only validation settings. No production release image was produced.

| Check | Result and boundary |
| --- | --- |
| Shared build packages, platform billing and DB | `pnpm exec vitest run packages/build-*/src packages/platform-server/src/billing packages/db/src --maxWorkers=2` passed 720 tests in 104 files. 30 tests and four files skipped. |
| Runner build services and routes | `pnpm --filter @zoeskoul/runner test src/services/build src/routes/build --maxWorkers=2` passed 1,012 tests in 121 files including local socket cases. Mocked Docker and renderer boundaries are not live isolation acceptance. |
| ZoeBuild regression | `pnpm --filter @zoeskoul/zoebuild test apps/zoebuild/src --maxWorkers=3` passed 5,289 tests in 728 files. 50 tests and three files skipped. An additional focused run of image placement, apply receipt scope and reviewed commit passed 42/42 after strengthening the checksum replay assertion. |
| Local imported fixture | `pnpm --filter @zoeskoul/zoebuild test importedCompatibility --reporter=verbose` with preinstalled synthetic starter dependencies passed 5/5. Real Vite builds, TypeScript, Node HTTP, health and immutable media. Before restoration the health GET returned non-JSON. After restoration it returned the required JSON. The four managed fixture assets were restored and served byte-for-byte. |
| Local PostgreSQL | `zoeWorkingPreview.postgres.acceptance.test.ts` passed 1/1 against a new PostgreSQL 18 cluster with TCP disabled, using temporary tables and a private Unix socket. Real selection, pin update, acknowledgement, same-manifest coalescing, stale cursor denial, project and owner denial, Stop and newer source revocation. Project read, checkpoint decryption and native media ports were fixtures. This was not a production schema acceptance or live storage test. |
| Renderer | The original Linux executable path was absent. The direct combined run had 19 failures in 41 tests. A temporary copy with only the Chromium executable path set to the installed Playwright macOS headless shell build 1259 passed all 37 `test_render` cases with Chromium sandboxing retained. The unmodified `compiled_asset_relay_test` suite passed 4/4 with local sockets. No change to the production renderer or its image. |
| TypeScript | The workspace typecheck for `@zoeskoul/build-executor-contracts`, `@zoeskoul/build-preparation`, `@zoeskoul/runner` and `@zoeskoul/zoebuild` passed. The ZoeBuild-only recheck also passed. Final builds run TypeScript independently. |
| Production-mode builds | Runner TypeScript build and runtime workspace smoke passed. ZoeBuild Next.js 16.1.1 webpack build exited 0, including TypeScript, 5/5 static pages and build traces. The final optimized compile step took 80 s. |
| Working tree | `git diff --check` passed. Main is unchanged at the baseline commit. All implementation changes remain unstaged, including new files. |

The suites include synthetic Worker responses, exact artifact and mandatory evidence validation, approved image placement, failed script, browser policy and runtime cases, interrupted checkpoints, stopped and active work, discard races, recovery, scoped owner access, history and publication regression tests. The lifecycle test went from saved 11 to private cursors 1,000,000,001 and 1,000,000,003 and back to 11. It observed two fresh admissions and one update using a mock controller. The tests do not cover all combinations of roles, concurrency, renderer failures, storage loss and live infrastructure.

No new runtime package or lockfile change was needed. TypeScript is already a ZoeBuild runtime dependency. Runner already declares parse5 7.3.0 at that exact lockfile version. The installed package resolves to the matching pnpm store entry. The synthetic Vite fixture used `tmp/v16d3b/starter/node_modules` through the existing test-only `ZOEBUILD_FIXTURE_NODE_MODULES` option. The renderer tests used the local Python packages under `tmp/v16d3c/python`. None of these fixture paths is used by application code.

## Exact changed-file inventory

59 files relative to the main baseline, including this report and new untracked files. Ignored local build and test outputs are excluded.

```text
V16D3D-RELEASE.md
apps/runner/src/services/build/tanstackDevelopmentPreviewAdmission.ts
apps/runner/src/services/build/tanstackPreviewSharedLifecycle.ts
apps/runner/src/services/build/tanstackPreviewThumbnail.ts
apps/runner/src/services/build/tanstackPublicMedia.ts
apps/runner/src/services/build/tanstackWorkerResultJournal.test.ts
apps/runner/src/services/build/tanstackWorkerResultJournal.ts
apps/runner/src/services/build/tanstackWorkerRuntimeSmoke.test.ts
apps/runner/src/services/build/tanstackWorkerRuntimeSmoke.ts
apps/zoebuild/src/app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx
apps/zoebuild/src/app/[locale]/projects/[buildProjectId]/ProjectRevisionHistory.tsx
apps/zoebuild/src/app/[locale]/projects/[buildProjectId]/zoeActivityIcon.ts
apps/zoebuild/src/app/api/build/projects/[buildProjectId]/assistant/tasks/route.ts
apps/zoebuild/src/app/api/build/projects/[buildProjectId]/source-history/route.ts
apps/zoebuild/src/components/builder/useProjectDevelopmentPreview.ts
apps/zoebuild/src/components/builder/useReactDevelopmentPreview.ts
apps/zoebuild/src/components/builder/useSharedPreviewDependencyPreparation.ts
apps/zoebuild/src/lib/build/advanceManagedImageReplacement.ts
apps/zoebuild/src/lib/build/importedCompatibility.test.ts
apps/zoebuild/src/lib/build/managedBinarySourceWriter.ts
apps/zoebuild/src/lib/build/operationVerificationPolicy.ts
apps/zoebuild/src/lib/build/prepareInitialWorkerWorkspace.ts
apps/zoebuild/src/lib/build/prismaManagedBinaryPort.ts
apps/zoebuild/src/lib/build/reactPreviewApplicationGateway.ts
apps/zoebuild/src/lib/build/reactPreviewDevelopmentBrowserRead.ts
apps/zoebuild/src/lib/build/reactPreviewDevelopmentDurableGrantServer.ts
apps/zoebuild/src/lib/build/reactPreviewDevelopmentEditorLifecycle.test.ts
apps/zoebuild/src/lib/build/reactPreviewDevelopmentEditorLifecycle.ts
apps/zoebuild/src/lib/build/reactPreviewDevelopmentHmrTicket.ts
apps/zoebuild/src/lib/build/reactPreviewDevelopmentStart.ts
apps/zoebuild/src/lib/build/reactPreviewDevelopmentUpdate.ts
apps/zoebuild/src/lib/build/reactPreviewServer.ts
apps/zoebuild/src/lib/build/reactPreviewSourceAttestationServer.ts
apps/zoebuild/src/lib/build/saveBuildProjectSource.ts
apps/zoebuild/src/lib/build/v0Presentation.owner.test.ts
apps/zoebuild/src/lib/build/zoeAgentBuildFeedback.ts
apps/zoebuild/src/lib/build/zoeAgentCheckpointStore.test.ts
apps/zoebuild/src/lib/build/zoeAgentCheckpointStore.ts
apps/zoebuild/src/lib/build/zoeAgentCommitOutcome.test.ts
apps/zoebuild/src/lib/build/zoeAgentCommitOutcome.ts
apps/zoebuild/src/lib/build/zoeAgentExecution.ts
apps/zoebuild/src/lib/build/zoeApplyReceiptScope.test.ts
apps/zoebuild/src/lib/build/zoeAssistantEditService.ts
apps/zoebuild/src/lib/build/zoeAutoApplyStyleEdit.ts
apps/zoebuild/src/lib/build/zoeChatActivity.ts
apps/zoebuild/src/lib/build/zoeConversationV2.ts
apps/zoebuild/src/lib/build/zoeGenerationContinuation.ts
apps/zoebuild/src/lib/build/zoeMediaPlacementWorker.test.ts
apps/zoebuild/src/lib/build/zoeTanstackEditProposal.ts
apps/zoebuild/src/lib/build/zoeTanstackReviewedApplyRoute.test.ts
apps/zoebuild/src/lib/build/zoeTanstackReviewedCommit.ts
apps/zoebuild/src/lib/build/zoeTanstackWorkerCandidate.test.ts
apps/zoebuild/src/lib/build/zoeTanstackWorkerCandidate.ts
apps/zoebuild/src/lib/build/zoeTanstackWorkerReceipt.ts
apps/zoebuild/src/lib/build/zoeTargetedSourceEdit.ts
apps/zoebuild/src/lib/build/zoeVerifiedCandidateEvidence.ts
apps/zoebuild/src/lib/build/zoeWorkingPreview.postgres.acceptance.test.ts
apps/zoebuild/src/lib/build/zoeWorkingPreview.ts
packages/build-executor-contracts/src/index.ts
```
