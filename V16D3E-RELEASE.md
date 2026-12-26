# V16d.3e — ZoeBuild billing readiness and service continuity

Prepared for operator review against deployed main revision `7fe99067cfc9e1d3b9f47ec4e18a7f7525c30012`. No deployment, production inspection, approval publication, migration, restart, staging, commit or push was performed. No prices, credentials or grants are supplied by this patch.

## Incident diagnosis

**The shared failure was caused by using a text-spending decision to control unrelated services.** The exact failing branch in V16d.3d can be identified from the symptoms. The individual production validation error cannot be recovered from those symptoms alone.

1. The credits endpoint read balances and entitlements separately. It tried `resolveProductionZoeBuildBillingProfile(PROJECT_TEXT_CANDIDATE)`, caught any exception and set both review flags to false. The composer then showed “AI spending setup incomplete”. With a successful ledger response and required metering, this means that **profile validation itself threw**. That call did not inspect provider credentials or the encryption writer. A missing key alone cannot explain that particular display.
2. The deployed resolver used the root-controlled file `/run/zoebuild-billing-approval/current.json`. Empty compiled arrays and historical examples did not authorize production. Missing path, unsafe ownership, permissions, invalid schema, mismatched terms, absent or duplicate approvals, model scope, verification age, published rates, conversion and operational evidence could each refuse admission. The legacy file required exactly one OpenAI Luna record. The gate subsequently required an OpenAI key and a valid result writer.
3. After the Stripe catalog had passed, the live plans endpoint called the same AI gate. An exception there alone produced `checkoutAvailability=temporarily_unavailable` and zero offers. Checkout and plan mutations repeated it. Free generation also required that gate after eligibility. Neither a positive ledger balance nor a valid subscription could correct a shared registry failure.
4. The former independent seven-day operational timestamp check could interrupt every dependent path even with current pricing. The reported missing host helper and empty timer journal establish no particular timestamp, registry state or key failure. The optional monitor is not the publication. The old worker also refused startup on a missing or structurally invalid publication, including for recovery.
5. The version-zero intent worker persisted a generic failure when the downstream edit returned a non-success response with a code and no message, no existing stored reply, no retained work and no pending intent recovery. Free billing refusal was one such return. The message did not establish that an AI call, a charge or a preview failure occurred.

**Production evidence still needed.** Correlate the original request ID, credits and plans responses, and the exact approval digest and observation time on each relevant consumer. A current check can diagnose a current refusal. It cannot reconstruct a replaced historical snapshot. No production error code is asserted here.

## What changes

The existing registry, verified ceiling arithmetic, commercial conversion and ledger remain authoritative. `resolveProductionTextOperation` selects one exact server-owned route, verifies its profile, checks the selected endpoint and credentials, checks the result writer for metered work, and narrows the approved envelope. Each attempt rechecks the current publication and rejects a changed model. No key search, manual model override, price discovery, browser approval or automatic fallback grants spend.

A valid old operational sign-off produces an administrator warning. Missing authorization, future or malformed dates, mismatched scope, missing references and changed economic terms still block. The model-limit and pricing evidence windows remain seven days, with rejection at the deadline. The earliest of those deadlines and any explicit price end controls validity. A newer administrative date never extends pricing. A missing publication is distinguished from invalid data, changed version hashes, expired prices and rate disagreements. A structurally broken whole publication blocks its metered routes. A broken individual v2 profile is isolated to its own key.

### Operation policy

| Operation | Required authority and behavior |
|---|---|
| Free planning | Authenticated eligible active Free month, website capability, freePlan route, funded reservation. No payment method, Stripe checkout or paid grant prerequisite. |
| Paid planning | Current generation grant and policy, paidPlan route, available eligible lots and reservation. |
| Initial generation | Platform classification, current action and database authorization where applicable, then the exact freeEdit or paidEdit route through the ordinary project agent. |
| Existing or imported edits | Ownership, current edit capability, funding, version and checkpoint fences, freeEdit or paidEdit and the same ledger. A restricted plan cannot upgrade through route selection. |
| Conversation and classification | Existing rate-limited, platform-funded read-only model by default. No customer balance or checkout dependency. Optional reviewed route described below. Public web search keeps its own OpenAI switch. |
| Images | Existing media authorization, provider, media pricing, storage, budget and reservation checks. Existing managed assets have their separate placement checks. |
| Video | Independent media eligibility, video pricing, credentials, reservation and completion checks. Text approval cannot enable video. |
| Subscription checkout | Live catalog identity, revision, bindings, products, prices, restricted portal, account and checkout reservation controls. Offer lookup failure pauses offers while preserving verified catalog presentation. |
| Subscription changes | Existing verified subscription, customer and catalog checks. A checkout pause does not revoke current paid-period entitlement proofs. |
| Credit purchases | Existing independent commercial controls. Top-ups remain unavailable in the credits API. Existing purchased lots remain subject to ledger policy. |
| Saved candidate verification | Current project, actor, authorization, exact revision, draft, checkpoint and verification checks. No text dispatch for verification alone. A new model step needs current approval and funding. |
| Monitoring and publication | Protected observations only. Worker startup records publication availability. New spend remains gated even if the worker starts for recovery. Explicit commercial release preflight still checks all text routes and live catalog selection. |

The credits API reports separate chat, planning and editing readiness alongside grants, account status and balances. Its legacy flags summarize whether any text operation is ready. They never authorize a request. The live plans route keeps using the Stripe provider. Paid-period capability and entitlement resolution in `v1FeatureAccess.ts` already runs independently of checkout.

### Generation and financial boundaries

Version zero requires the exact queued request, owner, execution epoch, operation ID and frozen instruction. The platform classifier supplies a routing hint. The worker refreshes scope and permissions, marks the initial handoff and forwards the existing durable grant and execution to the edit service. The edit rechecks funding before reservation. Signed dependency preparation verifies the initial workspace against the active execution and staged checkpoint. Preview offers run asynchronously after checkpoint persistence. An offer failure logs a deferred batch. Required compiler and promotion checks remain in force.

The handoff now records a safe phase, status, request ID and allowlisted reason. Code-only responses get guidance for access, funding conflicts, rate limits, preparation, billing and held reservations. No prompts, source, raw provider error bodies or secret values are required. Uncertain outcomes keep their holds. Resume the original task and reconcile its receipt before considering another paid request.

Atomic reservation, wallet restrictions, monthly and paid lots, budgets, refunds, actor attribution, concurrency, result encryption, exact ordinal replay and ownership checks stay in their existing paths. The bound request, observed response, priced receipt and trusted settlement recovery retain the provider identity. Cross-provider replay cannot overwrite a receipt. OpenAI uses the authenticated input counter, default tier and cache-write accounting. DeepSeek uses a reviewed hard inclusive input ceiling and its actual prompt cache hit/miss counters, completion total and reasoning subset. The shared SDK does not inherit OpenAI organization or project headers, follow redirects or retry DeepSeek generation. Missing or contradictory receipts cannot settle. Neither transport can settle a metered response under a different model identity.

The V16d.3d preview and promotion policy remains in place, including incremental OJ 0.5.20 development, two effective preview slots, Vite compilation, navigation, advisory browser warnings, revision history, managed media and separate publication authorization. Central Accounts, ordinary and standalone functional testing, AI browser debugging and autonomous functional repair remain disabled. Learning, Student and Teacher were left paused.

## Operator configuration and diagnostics

- Keep the existing read-only directory mount, root-owned directory and regular file with no group or world write permission, no symlinks, and the 64 KiB size limit. The host tool targets `/opt/zoeskoul/secrets/zoebuild-billing-approval/current.json`. Verify the mount on both web and worker. Atomic replacement inside the mounted directory is visible without rebuilding images.
- Schema 1 remains supported without a data conversion. Schema 2 is optional after all consumers support it. It has exactly `schemaVersion`, `routes` and `models`. The five route keys are `freePlan`, `paidPlan`, `freeEdit`, `paidEdit` and `conversation`. Values are exact `provider/model` keys or null for unavailable routes. Each of up to 16 model keys contains the existing single-entry `profiles`, `priceReviews` and `operationalReviews` arrays. Keys, provider, exact returned model, price ID, USD rates, tier, endpoint, limits, source evidence, owner conversion and operational references must agree. Optional v2 `effectiveUntil` participates in the immutable version hash. Use canonical UTC timestamps with milliseconds.
- OpenAI requires `OPENAI_API_KEY` and the global v1 endpoint. DeepSeek requires `DEEPSEEK_API_KEY` and an unset or exact `https://api.deepseek.com` base URL. A reviewed DeepSeek profile requires zero separate cache-write rate and `evidence.providerEnforcedInputLimit` equal to the full provider-enforced maximum billed input. The entire bound is reserved. No local tokenizer estimate is accepted. If that guarantee is unavailable or exceeds the operation limit, leave the route disabled. Short limits are 20,000 input and 4,096 output. Agent limits are 272,000 and 16,384. No live DeepSeek terms were certified. Gemini and Claude remain unavailable for metered text pending verified accounting and dispatch contracts.
- Leave `ZOEBUILD_CONVERSATION_ROUTE` unset for the existing platform chat route. Set it to `reviewed` only with explicit v2 conversation approval. This pins classification and answers to that route with bounded usage and platform cost diagnostics. No silent substitution occurs on failure. An OpenAI outage can still affect classification if the default chat route is selected, even with another edit route ready.
- Metered calls require a valid `ZOEBUILD_AI_RESULT_ACTIVE_KEY_ID` and matching `ZOEBUILD_AI_RESULT_KEY_V1`, `_V2` or `_V3`. Retain historical decryption keys. Provider and writer secrets remain process configuration. Changes may require an authorized runtime rollout. A price-file rename does not rotate secrets.
- Use the existing monitor-secret header `x-zoebuild-admin-monitor-secret` on `/api/internal/admin/readiness?scope=billing-detail` over the protected operator channel. Review publication errors, invalid or changed keys, per-model price version, deadline and review warning, and affected operations. The legacy `scope=billing` summary remains available. These observations describe the responding process, not a live provider, balance, checkout or worker probe. For a due review, audit account scope, funding, reversals, recovery, route enforcement and monitoring. For invalid or expired pricing, obtain current independent evidence before authorizing further spend. For a missing key, correct that provider's secret configuration. Never print credentials or approval contents into incident logs.
- Validate proposed bytes using the existing image's `apps/zoebuild/scripts/zoebuild-billing-approval-check.cjs` on stdin. It checks every model and enabled route offline. Keep approval history, operator identity, evidence digests and prior bytes. The optional host `approval.py` supports status and unchanged-terms renewal only. It verifies candidate and current digests, lock, fresh protected evidence, runtime validation and rollback backups. V2 evidence also binds modelKey and pricingVersionId, with six distinct new references per model. A schema, price, provider or routing change requires a separately reviewed full publication. Renewal cannot perform it. The absent host utility was not installed here.

## Regression record

| Check | Result and limits |
|---|---|
| ZoeBuild source suite | 5,299 passed, 50 skipped. Includes free and paid access, checkout, pricing, missing keys, provider isolation, action handoff, interrupted tasks, verification, working candidates, media and revision policy. Ordinary suite excludes opt-in acceptance files. |
| AI JSON, platform AI credits, billing and build routing | 488 passed, 30 skipped. Includes insufficient funds, conflict, ledger errors, settlement, reversals and provider identity. Provider HTTP and payment fixtures are simulated. The actual DeepSeek SDK was exercised with stubbed fetch. |
| Runner build and route tests | 1,012 passed. Includes incremental updates, preview capabilities, slot limits and advisory browser policy. |
| Operator scripts | 30 Node tests and 5 Python tests passed. Offline validator accepted a synthetic two-model publication and refused rate drift. |
| Disposable PostgreSQL | Working-preview SQL acceptance passed with temporary tables, fixture hydration and checkpoint ports. Separate Prisma transaction checks passed for both providers, including duplicate binds, tenant and provider mismatch, receipt replay and conflicting cost. No customer database or full live ledger was used. |
| Imported application | Five fixture tests passed, including real local Vite compilation and loopback HTTP checks before and after restoration, plus incomplete-batch rejection. |
| Static validation | ZoeBuild, AI JSON and platform-server type checks passed. Isolated Next acceptance compilation and static generation passed. No deployable image was built. |

Docker was unavailable and no local OJ executable was present. Live OJ/browser synchronization, production credential and mount state, actual provider responses and charges, Stripe checkout, customer account journeys and a full deployed version-zero build were not verified. No paid or production requests were made. The local database was disposable and used no migrations.

## Migration and rollback

No database migration, backfill, balance adjustment, entitlement rewrite or mandatory registry conversion. Existing provider and receipt fields already store strings. Review and integrate on main before any authorized release. Use only verified clean main commits for production builds. Preserve immutable image digests, previous approval bytes and rollback artifacts.

For rollback, pause new affected dispatches and preserve pending holds, receipt evidence, encrypted results, keys, checkpoints and execution identities. If v2 was adopted, restore the last audited compatible v1 file on all consumers before returning to the previous image digests. Do not extend expired terms. An expired rollback publication must remain closed to spend. Restore matching service configuration and monitor tooling through the owner-authorized release process. Old code cannot reconcile DeepSeek receipts. Resolve or isolate those holds with the compatible recovery path before downgrade. Recheck readiness, entitlement reads, saved-work verification and checkout independently. Never replay a paid request to test rollback.

## Changed files

59 files, including this release record. All changes are unstaged.

### ZoeBuild application

- `apps/zoebuild/src/app/api/billing/credits/route.ts`
- `apps/zoebuild/src/app/api/build/plan/route.ts`
- `apps/zoebuild/src/app/api/internal/admin/readiness/route.ts`
- `apps/zoebuild/src/components/builder/ZoeBuildPromptComposer.tsx`
- `apps/zoebuild/src/lib/billing/liveCheckoutPresentation.ts`
- `apps/zoebuild/src/lib/billing/platformStripeProvider.ts`
- `apps/zoebuild/src/lib/billing/v1FreeWebsitePlanningAdmission.ts`
- `apps/zoebuild/src/lib/build/billingApprovalHealth.ts`
- `apps/zoebuild/src/lib/build/billingReadinessDetail.ts` (new)
- `apps/zoebuild/src/lib/build/costAwareZoeBuildPlanning.ts`
- `apps/zoebuild/src/lib/build/firstReviewedPaidEditModelV12J16B.ts`
- `apps/zoebuild/src/lib/build/meteredAiJsonExecution.ts`
- `apps/zoebuild/src/lib/build/meteredZoeBuildPlanning.ts`
- `apps/zoebuild/src/lib/build/productionAiBillingReadiness.ts`
- `apps/zoebuild/src/lib/build/productionAiBillingRegistry.ts`
- `apps/zoebuild/src/lib/build/projectTextPolicyBounds.ts`
- `apps/zoebuild/src/lib/build/publishedModelPriceReviews.ts`
- `apps/zoebuild/src/lib/build/reviewedAiBillingRegistry.ts`
- `apps/zoebuild/src/lib/build/serverOwnedZoeBuildMetering.ts`
- `apps/zoebuild/src/lib/build/v1LocalProjectTextBilling.ts`
- `apps/zoebuild/src/lib/build/verifiedAiCreditReservationPolicy.ts`
- `apps/zoebuild/src/lib/build/zoeAgentCheckpointStore.ts`
- `apps/zoebuild/src/lib/build/zoeAssistantEditService.ts`
- `apps/zoebuild/src/lib/build/zoeAssistantIntentService.ts`
- `apps/zoebuild/src/lib/build/zoeBillingDiagnostic.ts` (new)
- `apps/zoebuild/src/lib/build/zoeConversationTransport.ts`
- `apps/zoebuild/src/lib/build/zoeIntentFailureDiagnostic.ts`
- `apps/zoebuild/src/lib/build/zoeProductionBillingGate.ts`

### Shared AI and financial libraries

- `packages/ai-json/src/deepseek.ts`
- `packages/ai-json/src/openai.ts`
- `packages/ai-json/src/usage.ts`
- `packages/platform-server/src/ai-credits/aiCreditLedger.ts`
- `packages/platform-server/src/ai-credits/aiCreditProviderRequest.ts`
- `packages/platform-server/src/ai-credits/aiCreditReconciliationAssessment.ts`
- `packages/platform-server/src/ai-credits/aiCreditReconciliationEvidence.ts`

### Operator tools

- `apps/zoebuild/scripts/zoebuild-billing-approval-check.cjs`
- `apps/zoebuild/scripts/zoebuild-commercial-preflight.cjs`
- `apps/zoebuild/scripts/zoebuild-generation-worker.cjs`
- `apps/zoebuild/scripts/zoebuild-live-catalog-release.cjs`
- `zoe-infra/hosts/web/billing-approval/approval.py`

### Tests

- `apps/zoebuild/scripts/zoebuild-commercial-preflight.test.cjs`
- `apps/zoebuild/scripts/zoebuild-live-catalog-release.test.cjs`
- `apps/zoebuild/src/app/api/billing/credits/route.test.ts`
- `apps/zoebuild/src/lib/billing/liveCheckoutPresentation.test.ts`
- `apps/zoebuild/src/lib/billing/v1FreeWebsitePlanningAdmission.test.ts`
- `apps/zoebuild/src/lib/build/firstReviewedPaidEditModelV12J16B.test.ts`
- `apps/zoebuild/src/lib/build/meteredAiJsonExecution.test.ts`
- `apps/zoebuild/src/lib/build/productionAiBillingReadiness.test.ts`
- `apps/zoebuild/src/lib/build/productionAiBillingRegistry.test.ts`
- `apps/zoebuild/src/lib/build/projectTextPolicyBounds.test.ts`
- `apps/zoebuild/src/lib/build/serverOwnedZoeBuildMetering.test.ts`
- `apps/zoebuild/src/lib/build/standaloneInitialMedia.owner.test.ts`
- `apps/zoebuild/src/lib/build/zoeIntentFailureDiagnostic.test.ts`
- `apps/zoebuild/src/lib/build/zoeMinimalChatRevision.owner.test.ts`
- `apps/zoebuild/src/lib/build/zoeProductionBillingGate.test.ts`
- `packages/ai-json/src/outputTokenLimits.test.ts`
- `packages/platform-server/src/ai-credits/aiCreditProviderRequest.test.ts`
- `zoe-infra/hosts/web/billing-approval/approval_test.py`

### Release documentation

- `V16D3E-RELEASE.md` (new)
