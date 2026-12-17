# ZoeBuild V1 production reliability correction — 2026-12-13

## Scope and repository evidence

- Branch: `release/zoebuild-v1-candidate-20261212`
- Accepted base: `49db0ed395b3cf6b304cfdbdff61aac70537b122`
- No deployment, push, merge, database mutation, image rebuild, or destructive cleanup was performed.
- Pre-existing changes under `zoe-infra/` were not modified by this work.

## Root causes

### Native preview downtime

1. Development preview reuse and the periodic sweeper used the immutable preview's one-hour hard lifetime. This closed even an actively used development runtime at one hour, while the durable browser grant has a twelve-hour absolute lifetime. The exact lease check, reusable claim, capacity sweep, and development sweep all used the one-hour value.
2. Browser grant renewal was disabled by `renewalDue: () => false`. The editor ran a renewal timer, but it could never renew the owner-authorized admission before the grant's thirty-minute idle fence.
3. A read-access response was treated as renderable before that path proved the exact Runner lease could answer application HTTP under current runtime/database authority. The later iframe admission did probe, leaving a window in which UI state could advance ahead of actual HTTP readiness.
4. Generic Runner identity/lease failures were returned as HTTP 404. That made lifecycle loss indistinguishable from an application route and produced repeated POST 404 symptoms with no bounded internal category.
5. HMR/controller recovery replaced the ready descriptor with `starting`, which caused the persistent host to make a still-authorized prior preview read-only even when the Runner could reattach the same healthy container.
6. The persistent host cached any `ready` descriptor, even before the application reported React hydration. Control-plane admission or HMR connectivity alone therefore influenced fallback presentation.

### Styling edits on existing database applications

Standalone lane selection depended on an explicit `standaloneDraft` request or an already-standalone checkpoint. A normal semantic `edit` for styling on an existing independent-PostgreSQL application could therefore enter the ordinary worker lane. The ordinary verifier did not carry the standalone database identity, preserved development migration baseline, or database-aware runtime verification plan. The resulting generic worker rejection was not evidence of a CSS defect.

The existing generation loop already provides the required bounded repair controls: artifact-bound compiler diagnostics, exact editable file/line/column filtering, draft fingerprints, rejection observations bound to the current draft digest, repeated-read detection, no-progress pausing, verification-only retry, durable checkpoints, and model-free infrastructure reconciliation. The incorrect lane selection prevented the database-aware implementation from being used in the observed case.

## Consolidated correction

### Preview lifecycle

- Added a development-specific twelve-hour hard lifetime while retaining the ten-minute genuine-idle cleanup and the one-hour immutable-preview cap. The registry now applies hard lifetime by lease mode.
- Exact development reattachment and both sweep paths use the same development hard lifetime. Health, source fingerprint, dependency fingerprint, runtime image, owner, project, revision, database binding, and quarantine checks remain mandatory.
- Browser admission becomes due after twenty minutes and obtains a fresh one-time, owner-authorized challenge before the thirty-minute idle expiry. The stable application origin remains unchanged; no capability is added to its URL.
- Read-access now performs a server-side `HEAD /` through the exact native Runner route before minting a browser challenge. This is idempotent and proves current lease, HTTP, runtime, and database authority without replaying application mutations.
- Runner native-route identity failures are a fixed internal `PREVIEW_ROUTE_STALE`/410 category. The application gateway translates this to a temporary 503 plus `X-ZoeBuild-Preview-Recovery: stale-route`, never exposes tenant details, and never retries the request. Database and transport classes retain their separate bounded categories.
- Added fixed-dimension `stale`, `database`, and `transport` route-failure counters to Runner preview observability.
- Native application proxy calls now carry a UUID request correlation through ZoeBuild and Runner. Bounded gateway/Runner failure logs include that correlation and the saved source revision, and temporary gateway failures return it as `X-Request-Id`.
- Controller/HMR recovery keeps an existing same-project ready iframe visible and usable while the canonical start path health-checks and reattaches the lease. A terminal failure still replaces it with an error. No alternate preview engine or duplicate container path was introduced.
- The persistent host caches a native fallback only after hydration/interaction (or explicit HMR-disabled mode), not merely after grant issuance or socket connection.

### Generation and database identity

- Added a server-derived standalone application identity read against the exact authenticated private project, current revision, managed provider, development environment, and non-deleted database resource.
- A fresh ordinary edit on an existing managed-database application now selects the standalone authoring/verification lifecycle even when the prompt is styling-only.
- Existing ordinary checkpoints, mismatched resumes, incompatible media/page operations, missing metering, invalid ownership/revision, and non-draft projects still fail closed rather than silently changing lanes.
- The correction reuses the existing standalone compiler, dependency seal, migration planning, verification database, existing-data copy, runtime checks, durable journals, promotion transaction, funding fence, and source CAS. It does not recreate the development database or promote unverified source.

## Changed-file inventory

Runner implementation and tests:

- `apps/runner/src/services/build/tanstackPreviewCapacity.ts`
- `apps/runner/src/services/build/tanstackPreviewSharedLifecycle.ts`
- `apps/runner/src/services/build/sharedPreviewRegistry.ts`
- `apps/runner/src/routes/build.previews.developmentNativeFetch.ts`
- `apps/runner/src/services/build/previewObservability.ts`
- Corresponding focused tests in the same directories.

ZoeBuild implementation and tests:

- `apps/zoebuild/src/lib/build/reactPreviewDevelopmentBrowserSession.ts`
- `apps/zoebuild/src/lib/build/reactPreviewDevelopmentBrowserRead.ts`
- `apps/zoebuild/src/lib/build/reactPreviewApplicationGateway.ts`
- `apps/zoebuild/src/lib/build/reactPreviewRunnerClient.ts`
- `apps/zoebuild/src/app/api/build/projects/[buildProjectId]/preview/[previewId]/development/read-access/route.ts`
- `apps/zoebuild/src/components/builder/useReactDevelopmentPreview.ts`
- `apps/zoebuild/src/components/builder/PersistentReactPreviewHost.tsx`
- `apps/zoebuild/src/lib/build/zoeStandaloneDraftAuthority.ts`
- `apps/zoebuild/src/lib/build/zoeAssistantEditService.ts`
- Corresponding browser, gateway, routing, lifecycle, and host tests.

## Verification results

### Automated regression

- Focused changed-path suites: 145 tests passed.
- Final native-route correlation suites: 41 tests passed.
- ZoeBuild full non-acceptance suite: 568 files passed, 3 skipped; 3,960 tests passed, 24 skipped.
- Runner full suite with host socket permissions: 188 files passed; 1,637 tests passed, 1 skipped. One unrelated deep-filesystem test timed out under full-suite load; its complete seven-test file passed alone immediately afterward.
- Runner typecheck: passed.
- ZoeBuild typecheck: passed.
- Runner production build plus `runner_workspace_typescript_runtime` smoke: passed.
- ZoeBuild Next.js production build: passed.
- `git diff --check`: passed.

The suites cover temporary HMR disconnect/rotation, exact lease reattachment, concurrent reuse, stale identity denial, renewal, failed startup, idle/hard expiry, database-backed preview authority, unknown mutation no-replay, worker reconstruction, compiler diagnostics and targeted repair, repeated/no-progress actions, dependency and infrastructure failures, verification-only retry, checkpoint/metering recovery, existing-data preservation, additive migrations, cross-tenant denial, read-only mounts, and disabled advanced-browser policy.

### Real integration acceptance

- Disposable local PostgreSQL 18 acceptance passed using a new Unix-socket-only cluster under `/tmp`. It verified role fencing and preservation of absent, complete, and interrupted migration histories. It did not use `DATABASE_URL`, Docker, a remote host, or an existing database.
- Live Docker acceptance was not run because the Docker daemon is not running (`Cannot connect to the Docker daemon`). Docker-mocked contract tests and Runner runtime smoke are not reported as live Docker acceptance.

## Security and policy verification

- Advanced AI-controlled browser/navigation/visual-debug/business-assertion policy remains disabled; no policy or advanced browser implementation file changed.
- Browser URLs still contain no Runner credential, durable grant, or preview identifier capability.
- Cross-tenant/malformed/stale identities share one fixed internal route class and disclose no existence detail.
- The readiness probe is HEAD-only. Failed GET/POST/PUT/PATCH/DELETE requests are never replayed automatically.
- Owner, current saved revision, source/dependency/runtime fingerprints, database binding, origin isolation, durable grant revocation/expiry, and source promotion CAS remain enforced.
- No cached-runtime dependency mountpoint or read-only workspace/dependency policy changed.

## Remaining risks and production gates

1. Run the existing live Linux/rootless-Docker preview acceptance on a host with the production socket/mount topology before activation. This workstation could not establish live container behavior.
2. Canary measurements are still required to establish a production baseline for active-preview availability, stale-route count, unexpected restart count, generation completion, first-pass compile rate, automatic repair/recovery, and credits per saved revision. The implementation adds classification/counters but does not justify a zero-failure claim.
3. The twelve-hour hard cap intentionally remains finite. An active session crossing that cap uses the canonical health-checked replacement path; it is not immortal.
4. Runner's unrelated deep-nesting test exceeded its five-second limit once under the full parallel suite and passed alone. Treat recurrence in CI as test-performance evidence, not as a waived failure.

## Minimal image rebuild scope

After all production gates pass, rebuild only images that package changed source:

1. ZoeBuild application image (`apps/zoebuild/Dockerfile`). Use the same new immutable digest for the web application and any `ZOEBUILD_SERVICE_IMAGE` generation-worker/private-authority roles that package this source.
2. ZoeBuild Runner service image (`apps/runner/Dockerfile`).

Do not rebuild the Runner execution/runtime image, thumbnail renderer, Fly preview gateway/receiver, ingress signer, publish control, PostgreSQL, R2/media, or learning/Judge0 images; none of their source or dependency contracts changed.

## Safe activation and rollback

Activation:

1. Complete live rootless-Docker acceptance and the normal release security/image scans.
2. Build immutable Runner and ZoeBuild application/service digests from the reviewed revision. Do not use mutable tags.
3. Close new preview admission with the existing maintenance/drain mechanism, allow active update/start transitions to settle, deploy Runner first, verify readiness/runtime smoke, then reopen admission.
4. Deploy the ZoeBuild web and service roles from the same reviewed source revision. No database migration is required by this change.
5. Canary an existing database-backed application: keep its current preview active across a renewal, perform a styling-only generation, verify the standalone lane, verify unchanged data through a server function, and inject a WebSocket disconnect and stale-route condition.
6. Expand only while stale-route, recovery, restart, generation, credit, and data-preservation indicators remain within the agreed thresholds.

Rollback:

1. Close new admission and let in-flight fenced operations settle; do not delete containers, databases, checkpoints, journals, or recovery archives.
2. Restore the prior immutable ZoeBuild web/service digest and prior Runner service digest, Runner last.
3. Re-run readiness and one existing-database preview/data check, then reopen admission.
4. No schema or data rollback is needed. The changes add no migration and retain the existing checkpoint/journal formats. Preserve failed-operation evidence for reconciliation rather than replaying mutations.
