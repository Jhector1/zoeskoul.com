# ZoeBuild automatic source saving

Investigated on main at `ef8917eb0e44c305d521dd1930abd505e2995418`. This change is confined to ZoeBuild. No data migration, toolchain setting, new queue or publication permission is required.

## Why a verified draft could stay at R8

The final automatic-save eligibility check validated each edited file without its original text. The source validator normally compares against the owner's baseline. For example, the registered root route already has a root-relative anchor. A valid change that preserved one could pass the full validator and isolated verification, then fail this second check. Fresh and resumed execution could return a proposal as a successful outcome without calling the source writer. This is reproducible with an existing anchor. The actual Terms project, its logs, receipts and billing ledger were not accessed. An expired grant, different source version or a storage error on that project is still possible.

The reviewed proposal builder also always appended an unverified message. Fresh verification then replaced it, but reopening or resuming a saved proposal omitted the receipt when building the message. That explains contradictory text even with intact evidence. A new execution ID on resume also permitted duplicate persisted messages. Duplicate text alone cannot establish duplicate model calls or charges.

## Canonical path and invariants

1. Submission binds the user, project, operation ID, client turn, source version, funding and requested auto-apply permission. A repeated identical submission returns its existing admission. The generation supervisor rechecks ownership and authority. The agent inspects owned source and stages bounded edits in the existing encrypted checkpoint.
2. Syntax repair and mandatory candidate verification remain in the agent. The final checkpoint retains evidence only for matching edits. Preparation, review and resume now render the same server verification summary. Diagnostics distinguish retained proof from the latest attempt. Old chat rows are historical and remain intact.
3. Ordinary authorized TanStack edits use the server's baseline for eligibility and enter `applyReviewedEdit`, the same boundary used for explicit apply. There is no second browser write. The writer revalidates current ownership, access, funding, protected files, exact edits, snapshot and checkpoint digest. Invalid, stopped or stale requests cannot advance the head. An ineligible auto-save surfaces an error and retains the draft.
4. Before saving, the active execution atomically records the saving stage and narrows its existing sealed grant to verification-only recovery of the exact edit digest. There is no new funding authority or extension to the original expiry. A transient or ambiguous response leaves the same operation eligible for the existing supervisor after 15 seconds, within the shared five-recovery limit. A lost saving checkpoint cannot replay original intent. A retry reuses current matching evidence. Missing or expired evidence requires the existing verifier. No model call is permitted in this save-only path.
5. The source transaction owns the successor revision, durable commit outcome, execution completion and chat receipt. An acknowledged commit must report exactly base + 1. An exact replay reads the outcome. The saved task disappears from active drafts. Identical proposal messages use the logical task, candidate, version and text for deduplication across execution epochs.
6. The task watcher refreshes chat on changes and suppresses draft controls during saving. It fetches the authoritative saved workspace, waits for an observed head or newer and respects local unsaved changes and history switches. The existing preview controller synchronizes the saved revision. Saving does not publish the site.

## Scope and recovery

Initial R0 promotion retains the existing separate first-revision proof at the same source writer. Existing pages, new routes, components, styles and other allowed source edits share the reviewed commit. Media placements still require their frozen asset receipts. Saved repairs keep provenance checks. Standalone database drafts, migrations, isolated compilation and scoped development promotion keep their grants and ordering. A bare private draft, connector permission, destructive migration or explicit review request does not authorize an ordinary automatic save. No new permissions were granted for these operations.

The four optional generation switches remain false in `zoeGenerationStepPolicy.ts`. Mandatory browser smoke remains required. A historical approval that explicitly required a stronger plan cannot be silently downgraded. Interrupted work with valid authority is recoverable. A prior terminal task with no active grant, revoked authority, an exhausted retry budget or a revision conflict needs owner recovery. No historical drafts are swept into source automatically. For an old R8 task check the owner-scoped task status, current source version and retained evidence, then use exceptional Resume save if its prior execution has already terminated. Never reissue the prompt to retry persistence.

## Local evidence and release limits

The opt-in PostgreSQL acceptance file exercises automatic R8 to R9, route creation with an existing route edit, repair before verification, mandatory review, interrupted persistence and supervisor reconstruction, lost evidence, stale revision, duplicate submission and duplicate apply. It asserts a single source advancement, chat receipt, draft retirement and model/compiler counts. The preview lifecycle test separately covers a lagging read, unsaved changes and duplicate notifications. The database fixture uses a disposable schema at 127.0.0.1 port 56497, database zb_lifecycle, created with Prisma db push. It stubs provider, Runner, authorization and parts of the read and billing interfaces. It reconstructs the worker from a persisted row in the test process. It does not test a physical host crash, migration-only triggers, paid-provider settlement, the deployed gateway or a live production account.

Run with the disposable database URL exported and no production credentials.

```sh
ZOEBUILD_LIFECYCLE_ACCEPTANCE=LOCAL_ONLY pnpm --filter @zoeskoul/zoebuild exec vitest run --config vitest.config.ts zoeAutomaticCommit.postgres.acceptance
pnpm --filter @zoeskoul/zoebuild typecheck
pnpm --filter @zoeskoul/zoebuild test --maxWorkers=3 --testTimeout=60000 --hookTimeout=60000
```

Before production, exercise R0 creation, a paid edit and disconnected preview recovery against a migrated staging database and the actual Worker. Confirm a single ledger entry per authorized model step, one durable successor and no publication. Keep rollback images and encrypted grants available. No release command was run.

For a separately approved app-only release, integrate just the AI scope into main, verify a clean checkout against the accepted remote commit and run the existing app release workflow. Use the same image digest for the app and its generation worker processes. An operator must approve activation after reviewing the plan. Stop on any scope, drift, migration or receipt refusal.

```sh
test "$(git branch --show-current)" = main && test -z "$(git status --porcelain)" && test "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" || exit 1
rev=$(git rev-parse HEAD)
python3 -B zoe-infra/hosts/zoebuild/production/deployment/release_build.py --revision "$rev"
python3 -B zoe-infra/hosts/zoebuild/production/fast-rollout/fast_app_rollout.py --plan --revision "$rev"
# Only after owner approval and a passing plan
python3 -B zoe-infra/hosts/zoebuild/production/fast-rollout/fast_app_rollout.py --deploy --revision "$rev"
```

## Changed-file inventory

- `apps/zoebuild/src/app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx`
- `apps/zoebuild/src/app/api/build/projects/[buildProjectId]/assistant/tasks/route.ts`
- `apps/zoebuild/src/lib/build/reactPreviewDevelopmentEditorLifecycle.test.ts`
- `apps/zoebuild/src/lib/build/zoeAgentExecution.ts`
- `apps/zoebuild/src/lib/build/zoeAgentTaskResume.owner.test.ts`
- `apps/zoebuild/src/lib/build/zoeAssistantEditService.ts`
- `apps/zoebuild/src/lib/build/zoeAutoApplyPresentationEdit.test.ts`
- `apps/zoebuild/src/lib/build/zoeAutoApplyStyleEdit.ts`
- `apps/zoebuild/src/lib/build/zoeAutomaticCommit.postgres.acceptance.test.ts`
- `apps/zoebuild/src/lib/build/zoeGenerationHandoff.test.ts`
- `apps/zoebuild/src/lib/build/zoeGenerationSupervisor.test.ts`
- `apps/zoebuild/src/lib/build/zoeGenerationSupervisor.ts`
- `apps/zoebuild/src/lib/build/zoeRetainedResumeCommand.ts`
- `apps/zoebuild/src/lib/build/zoeTanstackAgentProposal.ts`
- `apps/zoebuild/src/lib/build/zoeTanstackEditProposal.ts`
- `apps/zoebuild/src/lib/build/zoeTanstackReviewedCommit.test.ts`
- `apps/zoebuild/src/lib/build/zoeTanstackReviewedCommit.ts`
- `docs/zoebuild/automatic-commit-reliability.md`
