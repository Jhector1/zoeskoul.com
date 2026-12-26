# V16d.3b storage and verification recovery

Local operator review on `main`, based on `534b2a691fe7fab55633ccd7b3b764c4b92c2fb1`. The V16d.3a deployment and image health were reported by the operator. This review used only the local checkout, service doubles and local runtime processes. No deployment, production connection, migration, resource deletion, container restart, commit or push was performed.

## Storage measurement and recovery

The private R2 client previously rejected a missing or malformed HEAD length before the historical object could be priced. The incident code alone cannot identify the affected response headers or object contents. The exact production cause still needs a sanitized R2 observation.

* The same scoped SigV4 signer requests the identity representation on HEAD and GET. Keys bind the owner, project and content digest. Publication keys also bind the revision and artifact hash. The compiled file total in BuildArtifact is never a bundle measurement.
* A trustworthy length must be positive and within the applicable bounds. Historical adoption additionally requires SHA-256 confirmation. Absent, malformed, compressed or partial HEAD metadata, specific HTTP length parser failures, or absent digest evidence for adoption lead to an exact signed GET. The reader counts and hashes bounded chunks and cancels on overflow. It rejects partial or still-encoded GETs, conflicting checksums, truncation and invalid lengths. A thumbnail without a key digest needs independent checksum evidence for fallback. Multipart ETags provide no SHA-256 proof.
* Scoped 404, denied credentials, network failure, malformed metadata and integrity failure remain distinct. Neither incomplete evidence nor a transient outage releases a charge. A missing required object needs recovery. An absent superseded target with no remaining dependency or hold requires no backfill. Active artifacts, rollback releases and recovery dependencies remain protected. No publication is repointed or deleted.
* The existing worker traverses owner IDs in pages of four, including archived projects, media, intents, resource accounts, reservations, publication records and independent databases. Runner reports the full owner inventory. Stale observations, hidden ownership mismatches and out-of-order samples cannot replace newer allocations. The independent database coordinator verifies cluster, resource, owner and allocation identity across remote reads. Missing records cannot erase a prior positive database charge. Retired database records require confirmed remote absence.
* The worker deduplicates immutable keys, performs remote reads outside transactions, then locks the existing resource account and rechecks ownership and the retained key. It adopts missing publication holds or settles exact pending holds once. Matching settled publications survive restarts without repeat downloads. The media sweep uses the same recorded-object matcher as the quota floor, reuses exact receipts and verifies sole historical upload intents before restoring missing settlement evidence. A bootstrapped intent already contributes to the meter. An interrupted pending PUT needs exact readback before promotion. Eligibility and settlement are checked again under the lock.
* The cursor is process-local. A restart begins another traversal. Durable progress resides in the existing account, intent and reservation rows. Deep media audits start on restart and recur after a five-minute interval between completed traversals. Regular scans run independently of editor activity. Failed owners do not prevent later owners from progressing. No schema or additional storage service was introduced.
* Conflicting quantities, unreachable retained data, unresolved allocation journals and orphaned reservation hashes are reported and retained. A hash alone cannot identify a safe deletion target. The existing verified managed-upload reclamation path remains the authority for releasing deleted stale uploads. This scan does not discover arbitrary unknown bucket keys or reconstruct missing customer bytes.

### Operator entry points

Run from `apps/zoebuild` with the approved worker environment and database identity. Each invocation makes one traversal. The dry run uses read-only PostgreSQL settings and skips mutation, claim and settlement. Both modes call the automatic worker's `advanceStorageMeasurements` and print aggregate counts without object keys or credentials. These commands were not executed against a live environment.

```sh
node scripts/zoebuild-generation-worker.cjs --storage-dry-run
node scripts/zoebuild-generation-worker.cjs --storage-reconcile
```

Review counters for missing, unconfirmed, inaccessible or conflicting objects. Repeat after resolving the cause. A successful process exit alone does not demonstrate complete recovery. Pending uploads are rotated in bounded batches. Verify the new settled bytes, stable second pass, rollback availability and customer ownership before accepting a rollout.

### Display and admission

A billing read no longer starts publication recovery. It shows the effective allowance, known catalog bytes, preview and database observations, publication settlements, pending bytes and incomplete categories. An absent sample is distinct from verified zero. During incomplete coverage the UI labels the known subtotal and withholds free capacity. The authoritative admission transaction still checks all required measurements and reservations. The plan allowance remains the greater of baseline and the highest active subscription period, plus independent purchases. Intermediate at 25 GiB leaves the 1 GiB baseline intact. Support actors use the project owner's ledger.

Cold OJ and Vite starts acquire a 1 KiB minimum growth hold before workspace construction, dependency preparation or launch. The same hold resizes to actual private blocks before registration. This catches missing measurements and exhausted capacity early. It cannot predict all final disk usage. A late quota failure remains possible. Healthy exact reuse retains authorization and does not acquire a new cold-start hold.

## Verification policy

The server resolver is `apps/zoebuild/src/lib/build/operationVerificationPolicy.ts`. Prompt text, role and model labels grant no exemption.

| Operation | Required evidence and outcome |
| --- | --- |
| Manual folder creation, rename, move or organization | Owner and writable-project checks, expected metadata, transaction and linked-reference checks. No change to immutable payloads or runtime. Linked trash and restore retain the historical manifest and source compare-and-swap checks. |
| Manual or assistant managed replacement | Both enter the same replacement journal and worker. Require owner, current revision, verified catalog objects, original or derivative bindings, compatible MIME, sizes, signatures, checksums, resource admission and unchanged public paths. Compare raw workspace and prepared application files and unaffected objects. Only the exact affected binaries and their timestamps can differ. Atomic promotion records that runtime verification was not run. No prior application receipt is inherited. |
| Ambiguous replacement or mixed code and media | Require the full runtime path. A successful runtime cannot override the replacement writer's narrower atomic delta checks. Bad format evidence fails closed. |
| Editor save and preview | An ordinary source save is an unverified draft. The registered preview checks identity, admitted media and SSR. Neither operation issues an application acceptance receipt. |
| AI proposal, reviewed source acceptance and recovery | Rebuild and verify the actual candidate unless a fresh, exact immutable receipt applies. Executable code, routing, imports, settings, server logic and unknown changes require runtime acceptance. The narrow existing local stylesheet draft exception excludes dependencies, URLs, new files and production. |
| New application and publication | Runtime verification and complete public binary evidence are required. Database-backed publication also retains its scoped database and render checks. |

## Production-mode health investigation

For reported run `336f357c-a3ce-425b-b204-6145b396c07c`, the status, JSON MIME and lack of redirect establish that an HTTP responder answered. They do not establish which middleware or route handled the request.

I built the registered TanStack starter with production Vite and inspected the generated route tree. The template's `src/routes/api.health.ts` registers a GET handler that returns the required JSON directly. TanStack Start's `createStartHandler` checks HTML negotiation on the terminal SSR fallback after route handling. With a missing handler, JSON-only negotiation there produces a JSON 406. Middleware can also answer before the handler. The original private candidate and its route tree were unavailable.

The reproduction used Node 22.23.1, Vite 8.1.5, React Start 1.169.4 and React Router 1.170.46. I ran the compiled Runner artifact reader and trusted Node wrapper with the canonical native MIME registry, a local artifact directory and an ephemeral loopback port. I rebuilt with the template health file omitted, then restored the identical file and rebuilt. All three home requests returned HTML 200. No redirects occurred.

| Production fixture and artifact SHA-256 prefix | JSON only | JSON plus low-priority HTML | Process to listener / through three probes |
| --- | --- | --- | --- |
| Registered, `48eb83a56fcdaf4f` | 200 JSON | 200 JSON | 739 / 1,006 ms |
| Route omitted, `d02acf09ea9fcf27` | 406 JSON | 404 HTML | 800 / 1,090 ms |
| Restored, `48eb83a56fcdaf4f` | 200 JSON | 200 JSON | 738 / 1,056 ms |

The shared adapter now sends `Accept: application/json, text/html;q=0.1`. A missing route is visible as a route failure. Only HTTP 200 with JSON, `ok === true` and `service === "generated-application"` passes the required health contract. Explicit 406, HTML, redirects and malformed payloads remain failures. The existing first-publication restoration helper is limited to an unambiguous missing template route on an eligible unactivated database-free draft. It uses normal owner and revision checks and still requires full verification. No customer handler is silently replaced.

The Runner records container start, isolated TCP listener, HTTP reachability, SSR, required database connectivity, required application health and client asset validation separately. Public media completeness is verified against the registered artifact. A listener or successful SSR alone grants no application acceptance. The separate database render lane retains its actual database probe and SSR contract. Ordinary and standalone functional testing, AI browser debugging and autonomous functional repair remain disabled.

## Candidate recovery and performance

The closed diagnostic categories cover infrastructure, storage, transport, platform contract, application source, media integrity, capacity and unclassified evidence. A 406 alone pauses verification. Recovery retains the same staged files and generated media. The existing bounded preparation and dispatch retries keep their three-attempt and five-minute limits. Retry-only recovery cannot authorize paid model work. Scoped compiler or route evidence can enter the existing bounded source workflow. Concurrent source or authority changes still block promotion.

The Runner can refresh a legacy 406 under its original journal identity. A newly negotiated 406 stays a terminal failed observation for that journal lifetime. The encrypted candidate checkpoint accepts only matching owner, project, source revision, prepared request, policy, snapshot, artifact, runtime and browser evidence within the existing 30-minute lifetime. Reuse rechecks live authority and any more restrictive commerce binding. Reuse never extends the original verification time.

Six local revision-4 worker samples used the same 384 × 384 PNG (3,228 bytes) and health failure fixture. Worker pickup through the save call and release took 4.98–11.96 ms, median 6.23 ms. Database, lock, object retrieval and persistence were doubles. The real registered preparation and media proof ran. Separate raster processing took 22.99–25.84 ms and proof took 4.50–5.36 ms. These intervals overlap the worker measurement and must not be summed. All six independent runs avoided compilation and application startup. One mixed edit dispatched once and the failed health result prevented saving. Checkpoint resume tests used one simulated initial provider call and zero additional calls. Fresh receipt reuse avoided both build admission and dispatch. These are local path measurements. No live latency improvement or paid savings estimate is established.

## Local verification

| Check | Result |
| --- | --- |
| Shared build application, executor contracts, build contracts, preparation, native storage reconciliation, ledger, capacity, paid periods and database coordinator | 55 files, 428 passed, 21 skipped. The full suite passed again after one concurrent run exceeded the five-second framing test timeout. No timeout setting changed. |
| Runner build services, build routes and workspace policy | 123 files, 1,019 passed, 1 skipped. Includes the OJ and Vite preflight checks, health negotiation and result journal. |
| ZoeBuild Web unit and integration suite | 726 files passed, 3 files skipped. 5,267 tests passed, 49 skipped. One earlier run timed out during dynamic test imports. Moving the dependency to fixture setup left the default timeout intact. |
| Storage traversal | 3 passed in a separate test file covering automatic, dry-run and operator reconciliation including owner error isolation. |
| Generation worker | Syntax check passed. All 12 platform identity tests passed with local socket permission. |
| Typechecks | Build application, build executor contracts, platform server, Runner and ZoeBuild passed. |
| Production builds | Runner TypeScript build and postbuild workspace runtime smoke passed. ZoeBuild Next.js 16.1.1 webpack build completed all five static pages. |
| Registered production starter | Three Vite production builds and nine loopback HTTP requests passed the status matrix above. |

The five disjoint test runs above total 6,729 passed and 71 skipped. Focused reruns, builds and the loopback reproduction are excluded from this total. The Web test script excludes opt-in acceptance files. Runner tests used local socket permission. No live Docker, PostgreSQL reconciliation, R2, Cloudflare Pages, paid AI or production browser acceptance is claimed.

## V16e integration review

The shared production policy remains OJ 0.5.20 for previews, Vite for builds and two effective preview slots. No Compose, rollout, pin, rollback, database schema or Central Accounts authority setting changed. Only the ZoeBuild infrastructure checkout on main was edited. Reconcile the following files with V16e before a later operator-controlled integration. Preserve owner-based grants, account locks, independent database identity, worker bootstrap and support authorization on both sides.

### Shared storage and entitlement code

- `packages/build-application/src/cloudflareR2ObjectStore.test.ts`
- `packages/build-application/src/cloudflareR2ObjectStore.ts`
- `packages/platform-server/src/billing/nativeStorageReconciliation.test.ts`
- `packages/platform-server/src/billing/nativeStorageReconciliation.ts`
- `packages/platform-server/src/billing/platformResourceLedger.test.ts`
- `packages/platform-server/src/billing/platformResourceLedger.ts`

### Worker service bootstrap

- `apps/zoebuild/scripts/zoebuild-generation-worker.cjs`

### Runner services

- `apps/runner/src/services/build/previewObservability.ts`
- `apps/runner/src/services/build/tanstackPreviewSharedLifecycle.test.ts`
- `apps/runner/src/services/build/tanstackPreviewSharedLifecycle.ts`
- `apps/runner/src/services/build/tanstackWorkerResultJournal.test.ts`
- `apps/runner/src/services/build/tanstackWorkerResultJournal.ts`
- `apps/runner/src/services/build/tanstackWorkerRuntimePolicy.ts`
- `apps/runner/src/services/build/tanstackWorkerRuntimeSmoke.test.ts`
- `apps/runner/src/services/build/tanstackWorkerRuntimeSmoke.ts`

### Web application and verification

- `apps/zoebuild/src/app/[locale]/billing/NativeStoragePanel.tsx`
- `apps/zoebuild/src/app/api/build/projects/[buildProjectId]/source/route.ts`
- `apps/zoebuild/src/lib/billing/nativeStorageDisplay.test.ts`
- `apps/zoebuild/src/lib/billing/nativeStorageDisplay.ts`
- `apps/zoebuild/src/lib/build/advanceManagedImageReplacement.ts`
- `apps/zoebuild/src/lib/build/catalogSourceLifecycle.ts`
- `apps/zoebuild/src/lib/build/cloudflareR2MediaServer.ts`
- `apps/zoebuild/src/lib/build/controlOwnedPreviews.ts`
- `apps/zoebuild/src/lib/build/hostedPublicationDatabaseBuild.ts`
- `apps/zoebuild/src/lib/build/managedBinaryResource.ts`
- `apps/zoebuild/src/lib/build/managedBinaryUploadJournal.test.ts`
- `apps/zoebuild/src/lib/build/managedBinaryUploadJournal.ts`
- `apps/zoebuild/src/lib/build/operationVerificationPolicy.ts`
- `apps/zoebuild/src/lib/build/prepareDetachedSavedPreviewRevision.test.ts`
- `apps/zoebuild/src/lib/build/prepareDetachedSavedPreviewRevision.ts`
- `apps/zoebuild/src/lib/build/projectFileOrganization.test.ts`
- `apps/zoebuild/src/lib/build/storageMeasurementTraversal.test.ts`
- `apps/zoebuild/src/lib/build/tanstackPublishArtifact.ts`
- `apps/zoebuild/src/lib/build/verificationFailure.test.ts`
- `apps/zoebuild/src/lib/build/verificationFailure.ts`
- `apps/zoebuild/src/lib/build/zoeAgentBuildFeedback.ts`
- `apps/zoebuild/src/lib/build/zoeAgentCheckpointState.ts`
- `apps/zoebuild/src/lib/build/zoeAssistantEditService.ts`
- `apps/zoebuild/src/lib/build/zoeGenerationSupervisor.ts`
- `apps/zoebuild/src/lib/build/zoePreparationRecovery.ts`
- `apps/zoebuild/src/lib/build/zoeTanstackAgentProposal.test.ts`
- `apps/zoebuild/src/lib/build/zoeTanstackAgentProposal.ts`
- `apps/zoebuild/src/lib/build/zoeTanstackReviewedCommit.test.ts`
- `apps/zoebuild/src/lib/build/zoeTanstackReviewedCommit.ts`
- `apps/zoebuild/src/lib/build/zoeTanstackWorkerCandidate.test.ts`
- `apps/zoebuild/src/lib/build/zoeTanstackWorkerCandidate.ts`
- `apps/zoebuild/src/lib/build/zoeVerifiedCandidateEvidence.ts`

## Remaining operator acceptance

1. Check live R2 responses for representative historical publication keys with sanitized status, length, encoding and checksum evidence. Verify the exact persisted byte count, signed request compatibility, absence of repeat downloads and unchanged active and rollback availability.
2. Use isolated PostgreSQL acceptance fixtures for concurrent new reservations, reconciliation, interrupted settlement, verified deletion, archived owners, stale observations and database allocation drift. Inspect the read-only traversal before approving live reconciliation. Investigate each unresolved orphan or missing required object with independent evidence.
3. Run both approved Linux preview adapters with the production Runner, owner storage authority and real database allocation controls. Exercise two simultaneous previews, blocked third admission, cold and reused starts and live media ranges. Compare only identical project, revision, media and dependency fingerprints. Recheck the earlier Compose compatibility finding before rollout.
4. Recover the reported candidate under its original authorized checkpoint where available. Inspect route tree, middleware and artifact evidence before attributing the production 406. Verify the existing application and database contracts, unchanged model-call count and stale checkpoint rejection with authorized live tooling. The local fixture cannot establish the historical cause.
5. Review production config and immutable image digests on a verified clean main commit. Keep Central Accounts authority and the four disabled functional and debugging capabilities off. Any deployment or live mutation needs a separate operator decision.
