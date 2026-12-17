# ZoeBuild V1 completion status

Last updated: 2026-12-05 (America/Chicago)

This report separates directly verified facts from approval-gated work. The repository had a large pre-existing dirty worktree when this takeover began; those changes remain user-owned and were not discarded, staged, committed, or pushed.

## Current release status

- **Local implementation and verification gates are green.** Runner and ZoeBuild typechecks, unit suites, PostgreSQL durability acceptances, Runner build/runtime smoke, ZoeBuild boundary/startup checks, and the official ZoeBuild production build pass.
- **Live release is not complete.** The exact project-scoped drain/release and retained Runner activation are consequential infrastructure changes and still require explicit operator approval.
- **Standalone hosted activation is intentionally not release-ready.** `hostedFencedRelease.ts` and the Python hosting pilot fail closed with `BUILD_STANDALONE_HOSTING_NOT_READY`; legacy activation-positive tests were skipped rather than weakening that gate.
- No database migration, live object-storage reconciliation, paid AI call, Stripe production activation, Git staging, commit, or push was performed during this takeover.

## GEN9K2A preview drain

### Verified checkpoint identity

- Exactly one persisted checkpoint matches the expected operation.
- Build project: `cmxayob6i0002wedl0dedugon` (Inventory Management System).
- Operation: `zb:edit:cmxayob6i0002wedl0dedugon:a6b7cd72-38ee-4c6f-a752-a760431ccc88`.
- Saved source version and current project head: `2`.
- Phase: `working`; staged files: `11`; next model ordinal: `48`.
- Checkpoint content SHA-256: `5aa4c6e5a7b1c4960d49c29ea637bc748b7a6bda4cf1d1d5713eb9212bdf5b03`.
- Project is unarchived and remains a draft.

### Root cause

- `ERR_PNPM_RECURSIVE_EXEC_FIRST_FAIL` is pnpm's wrapper error, not a Runner health result.
- The exact wrapper was reproduced when `tsx -e` transformed a diagnostic containing top-level `await` as CommonJS. Esbuild emitted `Top-level await is currently not supported with the "cjs" output format`, and pnpm then emitted the recursive-exec wrapper.
- A sandbox-denied `tsx` IPC endpoint can produce the same wrapper. Diagnostics must preserve the underlying error and run in the authorized network/runtime context.
- This was an invocation/environment problem; no Runner production-source workaround was introduced.
- The Downloads copy of `zoebuild-gen9k2a-inventory-preview-drain.ts` exists, but macOS privacy controls denied terminal reads and hashing. The revised diagnostic was absent at its expected path.

### Runner and tunnel evidence

- Canonical SSH target identity: `jean-VirtualBox|jean`.
- Existing `127.0.0.1:8080` listener is SSH-owned; local and guest `/healthz` both returned HTTP 200.
- Recovery LaunchAgent is running and its latest status is `ingress-healthy`.
- Authenticated `/health` and `/metrics` returned HTTP 200 without credentials being printed.
- Exact retained preflight: admission open and all 11 readiness counters equal zero.
- Rootless Docker API: rootless security enabled, runtime image `sha256:0266690d220996179aa42e73f8614a3622f58ab55c77271ed43b159cd0bb723e`, zero managed Runner containers.
- Workspace root is canonical, has zero `zoeskoul-run-*` allocations, and has no `.zb-db-upstream` pilot socket.
- Independent metrics showed zero active, starting, closing, quarantined, and reserved preview leases.

### Drain acceptance status

- The independently verified Runner state is already idle.
- The canonical owner/project-scoped drain followed by exact-token release was prepared, but execution was rejected pending explicit approval because it creates and releases a live admission barrier.
- No barrier was created and no preview was stopped.
- Expected already-idle acceptance:

  ```text
  GEN9K2A_PREVIEW_DRAIN=PASS
  STOPPED=0
  BARRIER_RELEASED=YES
  DATABASE_WRITES=0
  AI_CALLS=0
  ```

## Retained Runner candidate

### Provenance and rollback preparation

- Retained directory: `~/.zoeskoul/gen8e-image-63ca28fff1514c7dbfae861bc44ef7eb/gen9d5-runner-89933eade0484181ab8b72e1543958c1`.
- `candidate.tar` SHA-256: `586c64861a9fc5a7e6eeb5934a6622c35189dc78a2ad18f026a1ad4ad0dc0cf2` (matches expected).
- `manifest.json` SHA-256: `50de0c6584173d17d2d08d480ca8cf819e96017ea7472afcc17b693db0a19411`.
- Activation entry point: `python3 -B remote.py`.
- Candidate scope is six Runner modules (five replacements and one new module) with matching source/dist hashes in the manifest.
- Accepted base image: `sha256:d5b67d7e3a4a880020ab2ba69adc2d32a25b06c26c1ecd8f66b7fbe49a39cb82`.
- Accepted tag: `zoebuild-gen9gc1-runner:diagnostics-099026b55655e13840b12b92`.
- Current live Runner uses that exact base image and is healthy.
- Rollback image: `sha256:4d2b03d882449be6dd45b732b13010b5d819da697dd0aaac1d1943e613511e35`.
- Prior evidence covers 645 packaged files and records active and rollback Compose overrides.
- Activation enforces offline image construction, source/dist parity, exact-image-only Compose change, service scope, isolation, network/config/mount parity, health, and fenced rollback.
- Database pilots remain disabled; expected migrations and AI calls are both zero.

### Activation blockers

- Activation stops and recreates the live ZoeBuild Runner and therefore requires explicit approval.
- The VM SSH account has no cached sudo credential. `sudo -n -u zoebuild-exec ...` reports `a password is required`; the operator must establish a fresh VM sudo timestamp before activation.
- Rootless executor health was independently verified through the existing Runner-mounted Unix socket. The failure is sudo authorization state, not executor downtime.
- Do not run `remote.py` until project-scoped drain/release acceptance passes and live activation is explicitly approved.

## V1 architecture and migration status

- Prisma reports 145 migrations and `Database schema is up to date`; no migration was applied by this takeover.
- The obsolete `BuildNativeDataRecord` table is absent and there are zero `zoebuild-native-data-v1` resource rows.
- The local migration ledger shows the shared-data retirement migration had already completed on 2026-12-04 at 21:55:05 America/Chicago, before this takeover.
- That retirement migration is fail-closed: it takes exclusive locks and refuses to drop the table if it contains a record or if a legacy resource has an unexpected shape.
- Independent PostgreSQL application databases are represented by the standalone coordinator/control-plane, credential journal, migration/runtime journals, and usage inventory. No SQLite application-data path was found in the verified standalone flow.
- Smart standalone-vs-ordinary generation routing, source promotion fencing, compiler/browser recovery, interactive Shopify chat actions, provider management, retained storage accounting, and billing enforcement are covered by the passing unit/domain suites.
- Hosted standalone activation remains deliberately hard-blocked by `BUILD_STANDALONE_HOSTING_NOT_READY`.

## Build-system repair completed

- Default Next 16 Turbopack production compilation stalled for more than 14 minutes with zero CPU, no child work, and all sampled workers parked in event waits.
- The supported webpack build surfaced a real CSS Module purity error in the project-shell resize stylesheet.
- The project frame now carries a CSS Module-local `frame` class while retaining the stable global `zb-project-frame` hook. Global descendant rules are anchored to that local class, preserving layout behavior and satisfying CSS Module purity.
- ZoeBuild's official build script now selects Next's supported `--webpack` path. The shared local-build wrapper still rejects every command except `next build` and `next build --webpack`.
- The official `pnpm --filter @zoeskoul/zoebuild build` command now completes compilation, TypeScript, page generation, optimization, and trace collection.

## Security verification

- Runner health/metrics used the canonical shared-environment wrapper; credentials were never printed.
- Public `/healthz` exposes basic liveness only. Readiness counters were verified through authenticated and in-container boundaries.
- Live Runner is non-privileged, read-only-root, runs as the expected unprivileged user, mounts only the expected rootless executor socket, and reports rootless Docker security.
- No readiness, ownership, provenance, rollback, billing, or barrier check was bypassed.

## Files changed by this takeover

Implementation/build repair:

- `apps/zoebuild/src/app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx`
- `apps/zoebuild/src/app/[locale]/projects/[buildProjectId]/ProjectBuilderShellResize.module.css`
- `apps/zoebuild/package.json`
- `scripts/run-with-local-shared-build.mjs`

Test/contract repairs aligned with current fail-closed implementation:

- `apps/runner/src/services/build/tanstackPreviewStartupHandoff.test.ts`
- `apps/runner/src/services/build/tanstackWorkerBuild.test.ts`
- `apps/zoebuild/src/components/builder/commerceWorkspace.owner.test.ts`
- `apps/zoebuild/src/components/builder/lovableProjectFrame.owner.test.ts`
- `apps/zoebuild/src/lib/billing/v1FreeTextRoutes.owner.test.ts`
- `apps/zoebuild/src/lib/build/projectAssistantResize.test.ts`
- `apps/zoebuild/src/lib/build/tanstackPublishPilotRoute.test.ts`
- `apps/zoebuild/src/lib/build/zoeConversationContext.test.ts`
- `apps/zoebuild/src/lib/build/zoeEditConversationHandoffV12K1.test.ts`
- `apps/zoebuild/src/lib/build/zoeExploratoryConversationRoutingV2B.test.ts`

Evidence:

- `docs/zoebuild-v1-completion-status.md`

## Verification results

- Typechecks: Runner, ZoeBuild, DB, and platform-server passed.
- Runner unit suite: 176 files passed; 1,478 tests passed, 2 skipped.
- ZoeBuild unit suite: 504 files passed, 3 skipped; 3,301 tests passed, 39 skipped.
  - Fifteen skips are legacy activation-positive specs that conflict with the deliberate standalone-hosting hard gate; the explicit no-mutation gate and remaining staging/auth/management coverage pass.
- Platform billing/project domain suite: 32 files passed, 4 skipped; 271 tests passed, 15 skipped.
- Runner production build and runtime workspace smoke passed.
- ZoeBuild official webpack production build passed.
- ZoeBuild app boundary check passed with no cross-app runtime source imports.
- ZoeBuild startup/recovery suite: 47/47 passed outside the loopback-restricted sandbox.
- PostgreSQL acceptance:
  - Agent checkpoint CAS, atomic inline/managed commit and rollback, execution fencing/serialization, chat lineage, durable chat activity, and standalone prepared checkpoint all passed.
  - Managed-binary resource accounting passed.
  - Platform resource ledger/catalog acceptance passed; retained native-storage inventory passed and rolled synthetic fixtures back.
- Prisma migration status passed: 145 migrations, schema current.

Expected unique-constraint, serialization, deadlock, and foreign-key errors printed by atomicity tests were deliberately induced; their rollback/fencing assertions passed.

## Verification intentionally not run

- Native object-storage reconciliation: read-only in intent but can send owner-derived object keys to live configured object storage; explicit approval is required.
- Real OpenAI/provider ledger acceptances: can incur paid calls; explicit approval is required.
- Stripe upgrade/downgrade/checkout production-path acceptances: explicit target and approval are required.
- Live Runner-backed application fixture acceptance: deferred until the retained Runner candidate is approved and activated.

## Remaining approvals

1. Authorize the exact project-scoped Runner drain followed immediately by exact-token barrier release for project `cmxayob6i0002wedl0dedugon` (expected `STOPPED=0`).
2. After drain acceptance and a fresh VM `sudo -v`, authorize `python3 -B remote.py` to activate the retained Runner candidate. No migration, AI call, or hosting activation is included.
3. Separately authorize live object-storage metadata reconciliation if desired. It performs no writes but may send owner-derived object keys to the configured storage service.

## Rollback instructions

- Do not manually remove containers or edit Compose state.
- For a failed approved activation, use only the retained script's fenced rollback path and recorded rollback override/base image.
- If rollback cannot be independently confirmed, keep ZoeBuild stopped as the activation script instructs and investigate before retrying.
