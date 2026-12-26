# ZoeBuild V16d.3a | Canonical runtime, storage and media reliability

## Review status

Local source review on `main` at `311fcec9d51bb4f9bfe3b2749f4d80be09b634ca`. Its parent is the supplied V16d.2 application revision `cfc99d83afeff22bc6d9f16b9c2a093e5abd5b83`. This change is uncommitted. No production inspection, SSH, migration, restart, rollout, hosting or renewal transition, remote deletion, push or candidate image build occurred. The original 58-file V16d.3 work is preserved. The following corrections use the supplied incident observations and local fixtures. **Release remains blocked on operator review and live acceptance.**

## V16d.3a release review

### December 26 media trace

The supplied browser log (lines 108–123) records four JPEGs initiated at `(index):408` and one MP4 and three WOFF2 fonts at `(index):418`, all returning 404 with the literal empty `?q=` on the same Pages origin. The supplied project ID reproduced that hostname with the local Pages label function. It identifies the project only. A hostname cannot establish which preview lease or saved head served a request. The exact eight targets live in `apps/runner/src/services/build/tanstackPublicMedia.test.ts` with synthetic bytes. No production filename or project exception was added to application code.

| Boundary inspected | Local finding |
| --- | --- |
| Source and URL construction | The registered TanStack starter's `publicAssetUrl` rejects query and fragment input, encodes raw segments and produces a pathname. The stylesheet module uses Vite's separate `?url` import. Reserved `__zoebuild_media/v1` literals map to verified native paths through `zoeNativeMediaLiterals` and `managedBinaryNativePlacement`. Replacements retain revision-local paths. Private source and thumbnail APIs use separate routes. No empty q producer was found here. |
| SSR HTML and CSS | The Web gateway inserts the HMR bootstrap and eligible badge after the opening head. Delivered line numbers can shift. Tests passed SSR image/video markup, inline font and background rules and external CSS with and without the empty query through the gateway unchanged. The original document, revision 6 workspace and full Initiator trace are unavailable. |
| Pages package and ingress | `pages_preview_package.py` and `reactPreviewPagesProvisionCore.ts` assemble an exact-host `_worker.js` and catch-all `_routes.json`. There is no customer media tree in this preview package. The worker passes pathname and search, the signer binds the original target, and Web uses the original target through the internal rewrite. Edge/signer and route tests preserve the distinction between no query, `?q`, `?q=` and a mixed query. |
| Revision and storage | Web resolves the durable grant, checks ownership and the saved head against its floor, then sends that exact head and preview ID to Runner. A regressed head can itself yield a 404. Runner fences the active lease before and after native transport. Recovered bytes require the exact stored source, fingerprint and container. Concurrent activity touches may change the lease object, so recovery resolves the rechecked object. Web rechecks the saved head and grant before releasing data. No previous, latest or alternate revision lookup was added to recovery. |
| Materialization and production output | Detached resolution verifies scoped bytes. Startup verifies admitted public files in the private workspace. The live writer checks changed bytes. Both fresh and restored worker artifacts require each admitted public file at its exact `client/` path with the original bytes, size and SHA-256. Missing, linked, corrupted or stale fixtures fail. A URL without an admitted binding cannot synthesize an asset. |

**The exact historical query producer and 404 cause remain unconfirmed.** A rejected query prevented the proposed recovery path from handling these requests. The console cannot establish why native delivery failed. Missing saved bindings, unavailable objects, incomplete materialization, revision drift and a native miss remain distinct hypotheses. The separate thumbnail 503s require their own authorized storage and request traces.

### Compiler policy and capacity

The dedicated Compose service defaults to `ZOEBUILD_PREVIEW_TOOLCHAIN=oj` and `ZOEBUILD_BUILD_TOOLCHAIN=vite`. Image pin refresh, candidate and rollback fixture renders retain the pair. Pin verification and live configuration checks reject missing or conflicting selections. The hosting baseline checks the global pair and retained Compose layer digests. The historical Vite canary instructions are superseded for this production configuration. Both adapters still use the same policy, storage, source authority, lifecycle and delivery implementation. Keep two effective slots and the existing actor and resource limits.

Use an approved immutable Linux amd64 runtime containing the existing OJ 0.5.20 derivative. The pool checks its binary digest label before updating pins or activating the runtime. The generic runtime build in `.github/workflows/build-images.yml` alone does not supply this derivative. A generic runtime without the pin will fail the guard. Confirm the current compatible runtime digest and rollback artifact before any rollout. No runtime image was built, pulled or inspected here.

**Compose compatibility blocker.** Local Compose 2.38.2-desktop.1 rendered the selections and budgets correctly but omitted explicit `create_host_path: false` on the admission bind. The strict admission check rejected that render with `RUNNER_ADMISSION_MOUNT_SCOPE`. The offline regression checks this refusal. Prove the exact read-only bind and complete admission render with the target CLI before release. The mount guard remains strict.

### Startup and reuse

The reported 36.34 s reuse and 14.90 s queue wait are historical observations. Their workload and overlap are unproven. No production speedup was measured.

- Join Web `[ZOE-HMR-START]` and Runner `RUNNER development preview timing` by validated request UUID. Web separates source preparation, actor lookup and Runner round trip. Runner emits JSON with one active phase at a time, accumulated milliseconds and visit counts in `attribution.phases`. The sum equals `attribution.totalMs`. This covers parsing through completion of the handler, including source authority, lock, runtime identity, queue, reuse health, retry waits, retirement, workspace, dependencies, media, compiler readiness, SSR, accounting, registration and cleanup where reached. The legacy `vite_readiness` name applies to the selected adapter. The older `stages` values can overlap. Do not add them to phase totals or add Runner time to Web round-trip time.
- Compare only equal `workload`, source version and operation path. The workload is a truncated actor-keyed HMAC over project, revision and source fingerprint. It excludes the compiler so matched OJ/Vite samples can be paired. Record compiler version, runtime digest, cache state, queue load and capacity separately. Discard unmatched or incomplete samples. No raw project, owner, source, URL or preview ID is needed in this timing record.
- Exact healthy reuse now runs outside the serialized cold-start queue even when it is idle. A miss returns to serialized admission. Reuse retains fresh authorization around health, drain and pause checks, lease and database checks. Runner reuses parsed detached manifests and derived identities only on private immutable snapshots. It skips ineligible starter matching for binary projects. Mutable disk usage, holds, signed lock and saved-source rechecks remain fresh. A synthetic queue of 14,900 ms exercises attribution without claiming an incident replay.

### V16d.3a local verification

| Final selection | Result |
| --- | --- |
| Runner build services, build routes and workspace policy, 3 workers | 123 files, 1,015 passed, 1 Linux-only strict disk test skipped. Includes both adapter policies, all eight concurrent URLs, detached storage, native 404 recovery, ranges and identity failures. Native HTTP responses were fixtures. |
| Focused ZoeBuild Web, 3 workers, acceptance files excluded | 25 files, 248 passed, zero skipped. Includes gateway, HMR, Pages provisioning, saved source, variants, thumbnails, verification scope and replacement journal. |
| Executor contracts, build contracts and build preparation, 3 workers | 33 files, 176 passed, zero skipped. Includes ambiguous source text, malformed escapes, encoded names and query exclusions. |
| Edge worker and signer | 24 passed, zero skipped. Local Pages package self-test and generated runtime template parity passed. |
| Deployment fixtures | 18 passed across preview toolchain, capacity and renderer policy. Runner admission self-test passed with mock/fixture checks. 6 image pin tests and 16 fast hosting tests passed. The Compose refusal above is an expected negative result. |
| Shell | Syntax checks passed for the dedicated deploy script, shared deploy script and pool helpers. Stubbed image inspection accepted the pinned runtime and refused a missing pin. |
| TypeScript | Runner, ZoeBuild and build-executor-contracts typechecks passed. |
| Local production builds | Runner production TypeScript build with OJ preview and Vite build settings plus postbuild runtime workspace smoke passed. ZoeBuild Next.js 16.1.1 production webpack build passed with `ZOEBUILD_BUILD_CHECK=1` and telemetry disabled, 5/5 static pages. |
| Worktree | `git diff --check` passed. Local, unstaged changes on main. |

Only local fixtures and loopback sockets were used for service tests. No new PostgreSQL acceptance run or migration was performed. Linux/Docker application execution with both real compilers, R2 reads, live Pages delivery, production timing, paid AI and end-to-end browser acceptance are outstanding. Ordinary functional testing, standalone functional testing, AI browser debugging and autonomous functional repair remain disabled.

## Findings and changes

### Preview accounting and capacity

The old cold path increased an account hold by 640 MiB plus 60,000 allocation blocks of 4,096 bytes, or **916,848,640 bytes (874.375 MiB)**. At 4.38 MiB of media and 142.21 MiB of previews this left about 3.04 MiB before even the 64 MiB workspace generation allowance and source files. The minimum prospective total exceeded 1 GiB by about 61 MiB. This explains the reported `private_install_hold` denial without requiring missing subscription grants.

- Start, update and verification use the existing serialized workspace-root capacity ledger. It checks the root ceiling, existing disk usage, outstanding reservations and filesystem headroom. The shared-group policy rejects unavailable measurements. A cold private installation reserves the install budget on the host. A shared dependency hit skips that hold. Generation and verification outputs use the platform budget. Existing sandbox, operation, lifetime and cleanup limits still apply. This is conservative admission accounting. It can count allocated blocks and an outstanding host hold simultaneously until release.
- An authorized, ready startup remains private while Runner measures its workspace with `du -skx`. The ordered registry passes measured private blocks through the existing authenticated saved-source authority. PostgreSQL locks the same account used by other writers, checks retained and pending usage and commits the exact hold before registration. Lease registration hands the hold to measured inventory. A failed final sync leaves a conservative commitment until the next scan. Overages reject activation and trigger teardown. Failed cleanup remains counted and quarantined. No source or media is deleted to make room. Actual private dependencies remain chargeable. Shared mounts, runtime images and transient verification work do not become customer charges.
- For live edits only prospective changed files enter the account hold. The host covers generated scratch space. The measured post-write inventory must pass before revision publication. Failed mutations quarantine the lease.
- Existing owner/project coordination, revision checks, bounded owner-aware waiting queue, jittered client retry, explicit stop/resume and journal-based startup recovery remain authoritative. Cookie-free native `HEAD /` liveness checks no longer refresh idle activity. Both immutable and development starts arm the sweeper. Quarantine prompts another teardown attempt at the next sweep. Capacity is released only on confirmed cleanup.
- **Keep two preview slots.** The existing calculator takes the minimum of global concurrency, memory slots and CPU slots. With 2,048 MiB divided by max(1,024, 1,024) MiB, 2,000m divided by 1,000m at the default 100,000 µs quota, and a global cap of three, the result is two. Verify the live quota. Keep the supplied actor ceiling of two. A third start can legitimately wait. Respect `PREVIEW_OWNER_LIMIT` separately from `PREVIEW_CAPACITY`. Review peak memory in each cgroup, combined host pressure, cold install disk high-water mark, teardown time and queue latency before changing budgets. Available host RAM alone cannot establish safe headroom inside the 1 GiB Runner.

### Storage reconciliation

The former generic warning had exactly two inputs in the worker, an unavailable independent application database observation or an incomplete published-object inventory. Both could fail together. The old event cannot identify which failed in production. A displayed zero is insufficient evidence. An application database reading of zero is valid only after proving absence or measuring it.

- The maintenance scan now reports `RESOURCE_STORAGE_MEASUREMENT_INCOMPLETE` with source, category, observation age in milliseconds when known (otherwise null), and retry state. No owner, project, object name, query, credential or response is logged. Database journal changes, absent expected databases, inconsistent ownership/cluster metadata and I/O failures are distinguished. Publication diagnostics distinguish missing required objects, invalid lengths or conflicts, and inaccessible storage. Look at the first source-specific event after rollout.
- Preview inventory, database observation, publication reconciliation and stranded upload recovery are independently attempted. Existing observation ordering, pre-fetch revision checks and account lock protect against old samples. Unavailable reads retain verified values. Fresh, already-covered transfers with no pending or total increase can settle during a database outage. New preview growth requires the database read. The retained ledger still accounts for native source and revisions, catalog originals, generated media, variants, previews, databases and serialized published bundles. A required legacy publication lacking a settled charge or hold blocks growth until reconciled. No synchronous remote inventory scan was added to project opening.
- The existing worker rotates pending native intents older than 15 minutes. For a scoped object, exact byte count and SHA-256 readback permit the same transactional settlement as an acknowledged PUT. Missing, changed or unreadable content retains its hold. Age alone never releases a reservation. Existing immutable publication settlements are reused. This does not audit every settled remote object on each scan. Persistently inconsistent journal evidence still needs operator investigation.

### Health verification and recovery

The isolated HTTP worker previously rejected redirects at its response boundary and the receipt collapsed several other statuses to `HEALTH_ENDPOINT_STATUS`. The reported historical code does not establish a redirect or a 401. The unauthenticated Pages gateway 401 is expected. The supplied project and checkpoint were not read or modified.

- The isolated verifier alone can accept an unfollowed redirect for `GET /api/health`. The worker classifies the location relative to the loopback origin and drops the destination. A closed artifact-bound failure receipt preserves HTTP status, method, safe route, MIME category, redirect class, SSR success and application reachability. A response cannot prove the handler ran. Handler execution stays unconfirmed. No unrestricted body, location, cookie or authorization header enters model feedback or diagnostics. Authentication and the registered 200 JSON contract (`ok: true` and `service: "generated-application"`) remain in force.
- Invalid 200 payloads and isolated 301/302/303/307/308/401/403/404/405/500 responses can enter the existing bounded source investigation. Inspect registered route generation, imports, middleware, auth scope, localization and redirects. A 500 does not by itself locate a source defect. Preserve unrelated behavior. Identical unchanged failures are bounded by the draft digest and diagnostic guard. Reverification uses the original verifier.
- 408/429/502/503/504 and eligible transport failures use the existing verifier recovery window (up to three attempts within five minutes, with backoff). Infrastructure retries reuse the staged request and identity without a new model turn. Journal replay permits re-probing an old status-only failure under its original identity fence. Stale or mismatched receipts cannot grant success. Ordinary and standalone functional testing, AI browser debugging and autonomous functional repair remain disabled.

### Replacement and preview media

The prior replacement worker flattened several verifier results into a single error. The reported 34–37 second failures establish neither an R2 outage nor an application health defect. No terminal operation is automatically replayed.

- Manual and authorized AI commands share the existing admission, source version, asset identities, execution lock, fencing and serializable writer. A server-issued verification UUID survives reclaim while the write attempt rotates. A prior running record can reuse its old attempt identity. Read-only preparation and eligible unclassified interruptions can requeue with the existing 30/60 second delays and five-minute deadline. The shared verifier owns classified retries. It cannot be given a second retry budget here. Failure codes preserve the stage or diagnostic and isolated HTTP status when available.
- The narrow proof prepares both revisions through the registered worker preparation path. It requires identical executable source, equal public path and MIME inventories, unchanged unrelated bytes and verified owner/project/object identities, lengths and SHA-256 for every replacement. Commerce, non-public assets, changed code and incomplete proofs take full verification. A successful proof commits only a media mutation. The revision records `verificationScope: "media-only"` and the journal explicitly says runtime verification was not run. It inherits no application correctness from either revision and issues no runtime receipt. The full branch requires a matching passed runtime receipt before recording `runtime`. The previous revision remains active until commit. Existing library organization and alias promotion rules remain in the source transaction. Preview sync has its own retry after save. Dismissal and activity polling remain independent of the durable job.
- Reference-based opening remains metadata-only for eligible heads. Execution still resolves detached immutable manifests through the saved-source authority, including original and optimized object namespaces. Legacy inline data and resolved detached data share the executable inventory. Only admitted binary descriptors define the required inventory. Comments, examples, inactive code, external URLs and dynamic strings do not block startup. Runner checks actual private files before launch and exact `client/` output before accepting a worker artifact. Live transitions validate the inventory before mutation. Missing or changed bytes fail closed. Dynamic URL construction cannot be exhaustively inferred from source literals.
- The inspected Pages preview path forwards requests through the authenticated application gateway to a live Runner revision. It does not upload a separate static Pages deployment for every editor save. On a plain, cookie-free **response** with status 404 and no redirect, the native proxy may recover a GET/HEAD for an exact `/media/` binding from the authorized lease snapshot. The lease and saved revision are rechecked. This never substitutes a different revision, follows redirects, overrides 401/403 or interprets a Vite transform as a cache key. Runner recovery and Web streaming share the raw query predicate. It admits no query, literal `?q=` or a single bounded `v`, `t`, `version` or `cache` value. Bare or nonempty q, repeated or mixed keys, arbitrary parameters and Vite transforms cannot opt into either path. Existing verified streaming serves large managed AV after a matching HEAD. Bounded byte ranges and content metadata are preserved. The eight reported URLs still need an owner-authorized trace. No live origin, R2 key, Pages cache or deployment was inspected.
- Project JPEG reads and automatic captures share pending work by authorized source identity and recheck access. Existing persistent objects are reused. The background variant worker now considers eligible smaller uploaded images and settled generated PNG, JPEG and WebP images with the existing local optimizer, metered catalog, durable claims and cooldown. The editor validates original bytes, reuses authorized persistent derivatives and bounds its in-memory fallback. Visible consumers share one in-flight request, use bounded backoff and revoke their own URLs. Unsupported, unclaimed or native-only inputs can retain a disposable thumbnail or icon. In-process deduplication is local to each process. The historical storage exception does not identify which remote operation failed.

## Historical V16d.3 local measurements

Times are medians of six runs in milliseconds. Prior figures come from the supplied V16d.2 baseline and the repository release notes. They are historical comparisons, with no controlled guarantee of improvement across runs.

| Measurement | Prior V16d.2 | V16d.3 local |
| --- | ---: | ---: |
| Reference editor retrieval, 72 images | 14.6 | 12.7 |
| Initial editor JSON | 23.1 KB | 23,143 bytes |
| Eager simulated object reads | 0 | 0 |
| Interactive composer | 300 | Unmeasured |
| Large-project replacement picker | 13.25 | 17.95 |
| Small fixture picker | 12.76 | 10.54 |
| Serializable replacement admission | 18.48 | 18.14 |
| Claim, hydration, preparation and durable commit | 41.07 | 37.59 |
| Small fixture picker through commit | 72.90 | 66.16 |

The same 72 PNGs (31,940,928 bytes) through hydrated retrieval produced 42,610,062 bytes of JSON, 72 simulated reads and a 2,470.45 ms median. The heavier picker was slower than the recorded V16d.2 run. Its test still made zero object reads. The small replacement fixture had pre-existing variants, simulated objects and real PostgreSQL. It excludes actual upload, worker queueing, application build, optimizer and browser sync.

A separate 384 × 384 PNG fixture (3,228 bytes) measured the canonical Sharp card conversion at 20.62 ms and the static equivalence check at 4.65 ms. These isolated measurements cannot be added to infer a production total. The previously reported failures took 34–37 seconds. **There is no measured production after time.** Collect browser Performance entries `zoebuild.replacement.upload` and `zoe-media-replacement-preview-sync` alongside worker `[ZOE-MEDIA-REPLACEMENT-TIMING]` events for prepare, optimization, verification and commit. Optimization is nested in preparation. The sync timer begins on saved-revision notification and ends at confirmation of that exact ready revision. Upload and sync require a real session to measure.

## Historical V16d.3 verification record

These are the original local results preserved for context. They predate V16d.3a. Overlapping reruns are listed separately and should not be summed.

| Check | Result |
| --- | --- |
| ZoeBuild Vitest, `apps/zoebuild/src` excluding `**/*.acceptance.test.ts`, 3 workers | 724 files passed, 3 skipped. 5,240 tests passed, 49 skipped |
| Skipped ZoeBuild groups | 22 managed binary application and 26 Prisma cases ran separately below. One local media usage test needs a pre-existing operator pilot video and an authorized provider read, and was left skipped |
| Runner build services, build routes and workspace disk tests, 3 workers | 122 files passed. 1,000 tests passed, 1 skipped for Linux-only strict accounting. Local Unix socket fixtures required permission outside the sandbox |
| Executor contracts, build contracts, build preparation, resource ledger, native reconciliation, standalone DB control and verification, media variants | 38 files, 250 passed, zero skips |
| Focused media, journal, thumbnail, receipt, AI feedback and verifier rerun | 9 files, 136 passed. Detached preparation and timing rerun, 7 passed |
| PostgreSQL 18 application integration | 22 passed. The two cold-miss and archived-owner reconciliation cases passed again with 20 filtered |
| PostgreSQL 18 managed binary Prisma | 26 passed, including duplicate admission, interrupted AI replacements, ownership, alias restoration and publication preservation |
| PostgreSQL resource ledger and managed binary resource acceptance | 5 + 1 passed. Includes concurrent admission, rollback, stale observation rejection, measured settlement and ambiguous PUT recovery |
| Paid-period PostgreSQL selection | 3 passed, 22 outside the selection. No full billing acceptance claim |
| Compiled Runner Python worker against synthetic HTTP server on 127.0.0.1 | 10/10 for 200, 301, 302, 307, 308, 401, 403, 404, 500 and 503. Same-origin and external classification verified, no Location or cookie returned. This exercises HTTP transport independently of Docker |
| Typechecks and builds | ZoeBuild, Runner and executor contracts typechecks passed. Runner TypeScript build and postbuild runtime smoke passed. Local Next.js optimized webpack build passed with `ZOEBUILD_BUILD_CHECK=1` and telemetry disabled |
| Repository | `git diff --check` clean. Main remains uncommitted |

The guarded database rehearsals used disposable loopback clusters on ports 55432 and 55437, both stopped. Local schema bootstrap encountered an obsolete tutoring index rename in `20260724045456_production_hardeing` and recorded that migration applied only on the disposable database. No migration file changed. This is not a clean-room migration-chain certification. A serialization test accepts Prisma's normal conflict or its raw query wrapper only with PostgreSQL SQLSTATE 40001.

The free-account cold miss used a real temporary directory, private file writes, the Runner registry and the actual local authority and PostgreSQL. Dependency installation was a fixture and filesystem free space was simulated. An earlier run on this Mac correctly failed the disk headroom check. The second concurrent installation reservation and third denial used the existing 2 GiB root limit with simulated free space. Queue, restart and orphan checks are local tests. Public media tests cover materialized files, linked or missing files, digest mismatches, synthetic client output, cache queries and video ranges. Object storage, provider responses and browser delivery are simulated where applicable.

Docker Desktop startup timed out and a subsequent daemon check failed. No real Docker install, isolated application build, container cleanup or host restart was demonstrated. No live R2, Cloudflare Pages, paid AI, production database, owner session, deployed screenshot persistence, browser interaction or end-to-end replacement timing was exercised. No images were published. Do not infer that the reported project, individual 404s or storage warning are resolved in production from these local results.

## Compatibility and release scope

- No new environment variables, subscription changes, quota grants or database migrations are required. Keep current authorized feature gates, trusted origins, private R2 access and actor limits. Keep default reference loading. Confirm the existing `20261226140000_zoebuild_account_storage_measurements` migration. Its local SHA-256 is `dd32ee654f2cd92807366c4bd1f6e4d8d7441b17d1fea3221bef9119697fbe1e`. Stop for review on schema drift.
- No saved-source conversion. Existing managed manifests, embedded media, reference drafts, immutable history and pending AI candidates remain under their original identity checks. A changed saved head still requires conflict handling. The replacement journal understands older records without the new optional verification ID. Drain work before rollback because an older reader may reject enriched in-flight records. Previously terminal replacements require a deliberate retry using the existing uploaded asset.
- The affected service images are `app_image` (ZoeBuild, generation worker and private authority) and `runner_image` (Runner and bundled HTTP worker). Both consume the updated executor contract. Follow the existing coordinated five-image manifest from a verified clean main commit, including `web_image`, `signer_image` and `hosted_runtime_image` where the release controller requires the full set. Preserve active and rollback digests, signatures, controller receipts and artifacts. Building the manifest does not authorize replacing the occupied gateway or changing independent renewal. No Fly, Learning, Student or Teacher work is included.

## Operator-controlled acceptance

1. Review and integrate accepted changes on main. Verify a clean commit, migration history, rollback compatibility and immutable image digests. Record the existing active manifest. Require separate owner authorization before any production step. Keep hosted gateway and renewal untouched.
2. Rehearse on isolated Linux with production-equivalent cgroups, free-space thresholds, Docker, real private object storage and test accounts. Close admission, drain active work, prove the compatible private authority, recover Runner journals and orphans, then prove warmup and readiness before opening controlled test traffic.
3. On a 1 GiB account reproduce the supplied media and prior preview usage. Force a real registered miss, observe bounded host hold, actual installation and measured settlement. Repeat a cache hit. Race starts and an upload near quota. Deny a real overage, verify no routable lease or leaked directory and unchanged source. Interrupt installation and teardown, restart the test Runner and confirm capacity returns only after verified cleanup. Fill both slots, queue multiple owners, deduplicate the same revision, confirm owner versus platform errors, jitter, idle expiry and stop/resume.
4. Observe source-specific diagnostics. Exercise missing, stale, inaccessible and inconsistent samples separately, out-of-order callbacks and lost PUT acknowledgment. Verify old charges persist, unrelated covered transfers succeed and unknown growth fails. Compare DB journal identity and publication inventory with authorized object metadata. Require automatic convergence or stop for investigation.
5. Reconfirm the saved head and staged digest for the reported version 6 checkpoint before resuming. Follow the existing verification identity through isolated SSR and health. Confirm the real status, media type and redirect class. Check middleware and generated routes against the registered handler. Ensure infrastructure retries use the existing candidate and verify provider work and debits are unchanged. Require a fresh valid build/runtime receipt before promotion.
6. Capture authorized revision 6 HTML around delivered lines 408 and 418 and the browser Initiator chain. Compare source, serialized HTML/CSS, compiler output and the signed request target. Trace all eight supplied URLs against the exact saved manifest, owner, object hash, materialized public path, compiled client path, active preview identity and authenticated Pages response. Check legacy and detached images, audio, fonts and video, cache-key requests, HEAD and explicit ranges. Verify denial of unauthorized requests. Repeat after a reference save and restore. Reject any unexpected missing asset, stale revision or authorization leak.
7. Exercise manual and authorized AI replacements with duplicate submissions, temporary read and verifier failures, interrupted workers and changed bases. Confirm one reservation and one committed revision, unchanged unrelated files and organization, and separate preview retry. Measure each phase with a real upload. Check thumbnail reuse after restart, simultaneous visible clients, transient 503s and fallback. Recheck heavy navigation, lazy panels, unsaved state, collapsed IDE and zero-cost suggestions.
8. Halt on quota drift, a missing asset, stale activation, duplicate provider billing, persistent unknown storage, unsafe capacity pressure or authorization regression. Keep admission closed and preserve evidence. Use only the operator-approved compatible rollback manifest after draining enriched operations. Never discard customer media or drafts as rollback.

## Changed files

- `V16D3-RELEASE.md`
- `apps/runner/src/routes/build.previews.developmentStart.test.ts`
- `apps/runner/src/routes/build.previews.developmentStart.ts`
- `apps/runner/src/services/build/previewObservability.test.ts`
- `apps/runner/src/services/build/previewObservability.ts`
- `apps/runner/src/services/build/previewWorkspaceStorage.test.ts`
- `apps/runner/src/services/build/previewWorkspaceStorage.ts`
- `apps/runner/src/services/build/sharedPreviewRegistry.ts`
- `apps/runner/src/services/build/standaloneVerificationCompilerWorker.test.ts`
- `apps/runner/src/services/build/tanstackDetachedMedia.test.ts`
- `apps/runner/src/services/build/tanstackDetachedMedia.ts`
- `apps/runner/src/services/build/tanstackDevelopmentPreviewAdmission.ts`
- `apps/runner/src/services/build/tanstackDevelopmentPreviewLeaseLifecycle.test.ts`
- `apps/runner/src/services/build/tanstackDevelopmentPreviewUpdate.ts`
- `apps/runner/src/services/build/tanstackDevelopmentSourceStore.ts`
- `apps/runner/src/services/build/tanstackNativeDevelopmentPreview.ts`
- `apps/runner/src/services/build/tanstackPreviewDockerDriver.ts`
- `apps/runner/src/services/build/tanstackPreviewDockerTransport.ts`
- `apps/runner/src/services/build/tanstackPreviewHttpBoundary.test.ts`
- `apps/runner/src/services/build/tanstackPreviewHttpBoundary.ts`
- `apps/runner/src/services/build/tanstackPreviewHttpWorker.ts`
- `apps/runner/src/services/build/tanstackPreviewLifecycle.ts`
- `apps/runner/src/services/build/tanstackPreviewSharedLifecycle.ts`
- `apps/runner/src/services/build/tanstackPublicMedia.test.ts`
- `apps/runner/src/services/build/tanstackPublicMedia.ts`
- `apps/runner/src/services/build/tanstackSavedSourceAuthorityClient.ts`
- `apps/runner/src/services/build/tanstackWorkerBuild.ts`
- `apps/runner/src/services/build/tanstackWorkerBuildPolicy.ts`
- `apps/runner/src/services/build/tanstackWorkerResultJournal.test.ts`
- `apps/runner/src/services/build/tanstackWorkerResultJournal.ts`
- `apps/runner/src/services/build/tanstackWorkerRuntimeSmoke.test.ts`
- `apps/runner/src/services/build/tanstackWorkerRuntimeSmoke.ts`
- `apps/runner/src/services/build/zoeToolchain.test.ts`
- `apps/runner/src/services/workspace/workspacePolicy.ts`
- `apps/zoebuild/src/app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx`
- `apps/zoebuild/src/components/builder/EditorMediaThumbnail.test.ts`
- `apps/zoebuild/src/components/builder/EditorMediaThumbnail.tsx`
- `apps/zoebuild/src/components/builder/ProjectImageReplacementPopup.tsx`
- `apps/zoebuild/src/components/builder/editorMediaThumbnailRequest.ts`
- `apps/zoebuild/src/components/builder/projectFileManagerPresentation.owner.test.ts`
- `apps/zoebuild/src/components/builder/projectImageReplacementClient.ts`
- `apps/zoebuild/src/lib/build/advanceManagedImageReplacement.ts`
- `apps/zoebuild/src/lib/build/editorMediaThumbnail.test.ts`
- `apps/zoebuild/src/lib/build/editorMediaThumbnail.ts`
- `apps/zoebuild/src/lib/build/managedBinaryApplicationIntegration.test.ts`
- `apps/zoebuild/src/lib/build/managedBinaryResource.postgres.acceptance.test.ts`
- `apps/zoebuild/src/lib/build/managedBinaryResource.ts`
- `apps/zoebuild/src/lib/build/managedBinaryUploadJournal.ts`
- `apps/zoebuild/src/lib/build/managedImageReplacementCommand.ts`
- `apps/zoebuild/src/lib/build/managedImageReplacementJournal.ts`
- `apps/zoebuild/src/lib/build/managedImageReplacementPromotion.test.ts`
- `apps/zoebuild/src/lib/build/managedImageReplacementPromotion.ts`
- `apps/zoebuild/src/lib/build/managedMediaReplacementJournal.test.ts`
- `apps/zoebuild/src/lib/build/prepareDetachedSavedPreviewRevision.test.ts`
- `apps/zoebuild/src/lib/build/prismaManagedBinaryPort.ts`
- `apps/zoebuild/src/lib/build/projectThumbnail.test.ts`
- `apps/zoebuild/src/lib/build/projectThumbnail.ts`
- `apps/zoebuild/src/lib/build/reactPreviewApplicationGateway.ts`
- `apps/zoebuild/src/lib/build/reactPreviewApplicationGatewayRoute.test.ts`
- `apps/zoebuild/src/lib/build/reactPreviewDevelopmentDurableRead.test.ts`
- `apps/zoebuild/src/lib/build/reactPreviewDevelopmentStart.ts`
- `apps/zoebuild/src/lib/build/zoeAgentBuildFeedback.test.ts`
- `apps/zoebuild/src/lib/build/zoeAgentBuildFeedback.ts`
- `apps/zoebuild/src/lib/build/zoeAssistantEditService.ts`
- `apps/zoebuild/src/lib/build/zoeMediaOptimizationServer.ts`
- `apps/zoebuild/src/lib/build/zoeOriginalMultipartAdvance.ts`
- `apps/zoebuild/src/lib/build/zoeProjectAgentLoop.ts`
- `apps/zoebuild/src/lib/build/zoeTanstackWorkerCandidate.test.ts`
- `apps/zoebuild/src/lib/build/zoeTanstackWorkerCandidate.ts`
- `apps/zoebuild/src/lib/build/zoeTanstackWorkerReceipt.test.ts`
- `apps/zoebuild/src/lib/build/zoeTanstackWorkerReceipt.ts`
- `packages/build-executor-contracts/src/index.test.ts`
- `packages/build-executor-contracts/src/index.ts`
- `packages/platform-server/src/billing/platformResourceLedger.postgres.acceptance.test.ts`
- `packages/platform-server/src/billing/platformResourceLedger.ts`
- `packages/platform-server/src/projects/standaloneDatabaseCoordinator.ts`
- `zoe-infra/hosts/runner/shared/deploy-pool.sh`
- `zoe-infra/hosts/runner/shared/pool-common.sh`
- `zoe-infra/hosts/runner/shared/test_verify_image_pins.py`
- `zoe-infra/hosts/runner/shared/verify-image-pins.py`
- `zoe-infra/hosts/runner/zoebuild/.env.example`
- `zoe-infra/hosts/runner/zoebuild/compose.yml`
- `zoe-infra/hosts/runner/zoebuild/deploy.sh`
- `zoe-infra/hosts/zoebuild/cloudflare-edge/preview-worker.test.mjs`
- `zoe-infra/hosts/zoebuild/production/deployment/checks.py`
- `zoe-infra/hosts/zoebuild/production/deployment/preview_toolchain_test.py`
- `zoe-infra/hosts/zoebuild/production/deployment/runner_admission.py`
- `zoe-infra/hosts/zoebuild/production/fast-rollout/fast_hosting_upgrade.py`
- `zoe-infra/hosts/zoebuild/production/fast-rollout/fast_hosting_upgrade_test.py`
