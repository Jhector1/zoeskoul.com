# V16d.3f — Permanent billing continuity and automated pricing verification

Prepared on main at `b10fec3fbfdc15346855ad993044e29de2aff8fd` after V16d.3e. The operator reports V16d.3d in production. This is a local, unstaged change. No production inspection, approval publication, configuration change, migration, container restart or release occurred.

**Activation requires genuine provider evidence, approved risk limits and validated controls.** Nothing here certifies current OpenAI or DeepSeek pricing. The existing expired publication alone cannot authorize spend. If the available provider material cannot establish every required term, leave that route suspended. Do not create a synthetic feed or refresh the file dates to recover service.

## Incident and scope

On December 26, 2026, the operator observed simultaneous refusal across consumers of the shared publication. Model evidence and published prices each had an independent seven-day age check. Approval health also projected a price expiry from those observation times. Renewing an operational review alone could never restore either check. Sharing one file synchronized the interruption. V16d.3e separated subscriptions and changed administrative expiry to a warning, but retained the two economic age checks.

The model evidence and rate validators now check source, chronology, scope, limits, categories and economics. Explicit validity, authorization and bounded continuity govern new spending. The seven-day administrative reminder remains advisory. The empty reviewed media fallback requires an explicit end for any future runtime entry. Existing live image and video budgets, usage versions, local image pilot and historical settlement remain separate. The developer-only text pilot keeps its original December 14 end. Grant lifetimes and unrelated retention periods are unchanged.

## Authority and decision matrix

The only positive approval authority is the protected `/run/zoebuild-billing-approval/current.json` directory mount from `/opt/zoeskoul/secrets/zoebuild-billing-approval`. Preserve root ownership, a regular file, safe permissions, stable group access for consumers and a read-only directory bind. The 64 KiB ceiling remains. Never mount confidential evidence into the application. Each profile carries its own verification object in its operational review. Environment measurements and incident files can only deny authorization.

| Observed condition | Decision for a new attempt | Operator response |
|---|---|---|
| No file, unsafe file, unreadable document or invalid outer schema | Block registry-backed spending | Restore protected, verified bytes |
| Historical v1 or v2 without verification, pending enrollment or no prior success | Block that profile | Enroll with actual evidence |
| Old human observation with valid economics, intact controls and current successful verification | Admit through all normal gates | Maintain audit records |
| Administrative review enters its final 72 hours or becomes overdue | Warn, retain eligibility | Review affected controls |
| Malformed or future observation, false attestation, invalid rate or version mismatch | Block affected profile | Investigate evidence and immutable identity |
| Before effective start or at/after contractual end | Block even with a fresh observation | Review a valid new revision |
| Missing route, unsupported provider, wrong model, unapproved operation, cap or endpoint | Refuse that operation, no substitution | Correct routing or separately authorize changes |
| Missing provider key or credential fingerprint mismatch | Refuse affected provider | Verify account, key and region |
| Missing result writer or required recovery key | Respect existing encryption and recovery failures | Restore proper keyring and retain historical keys |
| Material rate, category, limit, tier, account, conversion or control change | Suspend affected scope | Targeted review and new economic revision where applicable |
| Ambiguous or incomplete provider content, certificate failure, revocation or incident marker | Block affected approval | Investigate and explicitly reauthorize |
| Scheduled check missed, verifier stopped, timeout, 408, 429 or server outage | Degraded admission only with previous valid success, time left and room for full reservation | Restore verification and monitor budget |
| Deadline reached, insufficient remaining exposure, invalid budget, isolation failure or ledger failure | No new affected dispatch | Reverify, restore ledger integrity or investigate |
| Ineligible free allowance, missing entitlement, wallet freeze, missing credits or spending limit | Existing account-specific denial | Resolve funding or access independently |
| Interrupted hold, duplicate request or uncertain charge | No repeat dispatch or speculative refund | Recover exact encrypted result or reconcile original receipt |
| Unrelated approved provider or operation | Evaluate independently | No cross-provider credential dependency |
| Default platform-funded conversation | Preserve existing OpenAI path and credential requirement | Never substitute another model |
| Explicit reviewed conversation | Exact v2 route, verified mode only | No degraded spend without a reservation |
| Checkout, subscription changes, balances and existing saved work | Preserve independent gates | Do not use aggregate AI status as a product switch |

The read-only release preflight still checks configured routes. Runtime admission is per request. A successful offline check does not establish provider access, customer funding or deployment readiness.

## Economic identity and operational evidence

Keep schema 1 for the existing OpenAI Luna entry. Schema 2 retains one to sixteen exact model keys, the five route keys and isolated profile failures. Preserve all original profile fields, human source observations, initial observation, catalog, conversion and price IDs. The v2 optional contractual end participates in immutable price identity. Never retrofit an end under an old ID. Review changes to financial terms through the full economic publication process. Enrollment cannot change model membership, routes, prices, caps, provider endpoint, region, tier or conversion.

The new `verification` contains `policy`, `approvalSha256`, `outcome`, `attemptedAt`, `degradedSince` and `lastSuccess`. The operator approves the following policy fields per model.

| Field | Required value or derivation |
|---|---|
| `authorizedOperations` | Nonempty unique subset of freePlan, paidPlan, freeEdit, paidEdit, conversation. Include the four funded operations for schema 1. Map only supported purposes in schema 2. |
| `verifierId` | `zoebuild-provider-check-v1` |
| `sourceUrl` | Reviewed primary HTTPS documentation or structured source on the provider allowlist, without credentials, queries or redirects |
| `contextTokens` | Actual provider context limit covering approved combined input plus billable output and the reviewed model output limit |
| `intervalHours` | Optional integer 1–168, default 24 |
| `maxUnverifiedHours` | Mandatory integer greater than the interval and at most 8,760. Count from last success, including normal time. No default or grace extension. |
| `exposureUsdNano` | Mandatory positive decimal integer string of at most 18 digits. One USD equals 1,000,000,000 nano-USD. Choose a conservative loss bound per price revision. |
| `accountKeySha256` | Lowercase SHA-256 of the trimmed provider credential in UTF-8, computed privately. Key rotation requires review. |
| `controls` | All six keys below, each with lowercase 64-hex `scopeSha256` and `evidenceSha256` |

The interval and duration ranges are implementation guardrails. They grant no risk budget. Approve a practical duration that includes recovery time and hourly scheduler jitter. Review combined exposure across all authorized prices.

Use independently measured release and account configuration. For each category, retain a reproducible manifest of actual relevant settings, control revisions, artifact digests and external scope identifiers. Use stable sorted compact UTF-8 JSON, without floating-point values, to compute the scope SHA-256. Hash the exact retained evidence file bytes separately. Configure `ZOEBUILD_OPENAI_CONTROL_DIGESTS` and/or `ZOEBUILD_DEEPSEEK_CONTROL_DIGESTS` in the shared protected ZoeBuild app environment as JSON maps of the six category names to measured scope hashes. Measure afresh on relevant releases and configuration changes. Never copy expected hashes into these measurements as proof. Models sharing a provider in one process must agree on its measured control scope.

| Category | Changes requiring review |
|---|---|
| providerAccountRegion | Provider account, project, credential, endpoint, region, tier or model scope |
| creditConversionEconomics | Price or conversion version, markup, cost calculation or loss limits |
| verifiedFundingAndReversals | Credit grants, free or paid authority, payment deduplication, refunds, reversals or wallet restrictions |
| uncertainChargeReconciliation | Receipt linkage, held charges, key custody, recovery and settlement behavior |
| generationAndEditRouteEnforcement | Route mapping, authorized purposes, transport bounds, reservation and dispatch enforcement |
| billingOperationsAndAudit | Verifier, source, time and exposure limits, monitoring, incident response and retention |

The six historical records reportedly returned empty evidence field lists. Preserve originals. Inspect actual contents under operator access. No empty or unrecognized record qualifies. Never infer missing attestations. A genuine existing V1 or V2 renewal record can be pinned after review of its scope. A new or replaced category uses a distinct protected `file:/opt/zoeskoul/secrets/zoebuild-v1-release/billing-evidence/<review-directory>/<category>.json` reference. Its record includes real `reviewerId`, UTC `reviewedAt`, `operatorApproval` equal to `APPROVE REVIEWED METERED CONTROL`, `category`, `scopeSha256`, exact `modelKey`, `pricingVersionId` and a nonempty `evidence` object. Use genuine supporting material and limitations. Retain unchanged valid records when only one category changes. Record the real responsible reviewer and date for the operational approval.

The approval digest covers canonical sorted JSON of profile, price review, operations excluding verification, and policy. It binds evidence references and pins independently from the legacy pricing ID. The protected owner and publication process establish authority. A digest alone authenticates no reviewer. Successful checks only replace machine state. `lastSuccess` contains UTC `observedAt`, `sourceSha256`, verifier identity and approval digest. Human timestamps and identities stay intact.

## Provider checks and renewal

The host verifier uses direct TLS, a six-second socket timeout, eight-second request deadline, a 1 MiB response limit, HTTP date within five minutes, zero reported cache age and identity encoding. It sends no provider credentials or model requests. The supported hosts are api.openai.com, developers.openai.com, platform.openai.com, api.deepseek.com and api-docs.deepseek.com under their respective providers. Extend the allowlist and adapters only through reviewed code changes.

The common decision compares every field produced by `provider_terms` in `approval.py`. Required terms are provider, model, currency, billingUnit, input, cached_input, cache_write, output, reasoning, longContextStartsAboveInputTokens, contextTokens, maximumOutputTokens, processingTier, region, endpoint, additionalBillableFeatures, effectiveUntil, cacheWriteDuration, inputAccounting and outputLimit. Rates are exact decimal strings per million tokens. OpenAI requires the reviewed 30-minute cache-write treatment, Responses input accounting and output cap including reasoning. DeepSeek requires cache hits plus misses, zero separate cache-write rate, provider-enforced maximumBilledInputTokens equal to the reviewed input ceiling and max_tokens. A missing guarantee prevents approval.

Two source formats are supported.

1. An actual provider JSON response must contain exactly `asOf` and `terms`. The source timestamp must be current within 24 hours. Duplicate keys, floating numbers, stale or future documents, extra or missing terms and semantic mismatches cannot renew.
2. For official HTML, plain text or Markdown, the protected billingOperationsAndAudit evidence contains `evidence.providerDocument`. It has `documentSha256` and `fields`, or a `documents` array of one to four such objects with unique `url` values, primary first. Cover every expected field exactly once. Each field has an unambiguous literal `before` anchor of 8–500 characters and an `after` delimiter of 1–500 characters around a disjoint literal value. Values must match directly, with grouping commas allowed in integer limits. Only categorical wording can additionally use an explicitly reviewed `literal` and its exact `normalized` meaning for the allowlisted categories in `parse_document`. Review the entire page, including exceptions and exclusions. A digest match cannot replace field extraction. Changed surrounding bytes require review even if selected values match. Do not select unrelated text, construct missing values, assume omitted features are free or treat a generic HTTP success as proof.

Checks retain raw provider bytes or a source bundle with URLs, individual digests and base64 bodies, previous and accepted registry bytes and an audit record under a new private evidence directory. A changed price takes precedence over an unavailable secondary page. Known adverse outcomes on the scheduled path create a deny-only `blocked-<approvalSha256>` file before candidate validation. The same approval stays blocked even if publication fails or old bytes are restored. Use the same protected marker for immediate operator revocation across consumers. Retain incident records. Recovery requires explicit review and a new approval digest.

The writer takes the existing nonblocking exclusive `.renew.lock`, validates candidate bytes with the application parser, and runs economic, operational and route validators on newly verified approvals. Unchanged invalid or blocked v2 entries cannot grant spend or prevent independent healthy observations. The writer rechecks pins, archived byte digests and current file identity and contents, fsyncs data and directories, atomically replaces the file, and verifies the installed digest. All writers must honor this lock. A failed publication leaves the former file or complete replacement. Compare recorded hashes before recovering. The original manual `renew` path is for historical pre-enrollment reviews and does not enroll continuity.

## Shared financial exposure

The earlier of the missed due time and first recorded outage starts the degraded window. Repeated failures never reset it. The hard cutoff is last successful observation plus the authorized maximum duration. Successful unchanged verification ends degradation. Known changes, revocation and actual contractual expiry always override the window.

For each new canonical text hold, including free, paid and administrator support, the existing wallet transaction acquires a PostgreSQL transaction advisory lock keyed by immutable price ID. It samples database epoch time after locking, requires READ COMMITTED, and rereads route, policy, credential and actual validity. The degraded sum counts every reservation for that revision created at or after the window start, across wallets, operations and processes. The ledger computes a conservative nano-USD ceiling per row.

```
ceil(maximumUnits × creditValueUsdNano × markupDenominator
     / (creditUnitsPerCredit × markupNumerator))
```

Prior ceilings plus the new full ceiling must fit. Allocation and insertion are atomic. Explicit UTC creation time avoids transaction-start and server-timezone errors. Settlement, release, refunds, reversals and interrupted charges never replenish that window. Idempotent recovery does not create another hold. A post-bind authorization change stops dispatch and leaves the linked hold for reconciliation. Existing usage validation, settlement, encrypted journal, actor and tenant attribution remain mandatory. Keep all reservation rows for at least the maximum approved observation window and any longer financial retention period. Measure query and lock latency at production scale before activation. No schema migration is required.

## Immediate recovery and operator installation

These steps are for the owner-controlled release window. No step was performed against production.

1. Preserve the deployed image digests, prior configuration, keyring, exact current.json bytes, ownership, SHA-256, evidence, active holds and execution IDs. Keep affected dispatch paused during mixed-version operation. Confirm the incident reflects observation age and inspect actual provider notices for revocation or contractual expiry.
2. Check the operator-supplied baseline against the file. Schema 1 is OpenAI `gpt-6-luna` at `https://api.openai.com/v1`, default tier and global scope. Recorded input, cached input, cache write and output are respectively USD 0.10, 0.01, 0.125 and 0.50 per million. Combined input is 272,000 and output and billable output are both 16,384. These are historical values. Independently verify all provider terms, including the actual model context and output limits. If any term changed, stop unchanged-terms recovery and obtain the appropriate new reviewed revision.
3. After acceptance, use a clean verified main commit and retain the immutable image digest. Install the reviewed Python 3 tool at `/opt/zoebuild-billing-approval-tools/approval.py` under root ownership, protected against other writers. Require system trust roots, correct clocks, DNS, provider TLS access, Docker CLI and the existing restricted host operator access to the local Docker socket. Confirm the application image includes the Node validator and tsx dependencies. Keep evidence private, root-owned and outside the consumer mount. Maintain disk and backup capacity.
4. Prepare a protected staging copy of the current file. Leave economics and historical model/price observations intact. Evaluate the six real records and replace only missing, inadequate or changed evidence. Supply approved control measurements, authorized operations, source bindings, risk limits and the policy above. Set `outcome` to `pending` and `lastSuccess`, `attemptedAt`, `degradedSince` to JSON null. Leave the approval digest empty only while computing it. Use UTC timestamps with milliseconds. Never insert a successful observation by hand.
5. Use the following read-only checks on the operator host. Set the candidate path to the protected staging file. Insert the printed approval digest for each enrolled price into that staging file. Independently review the resulting current and candidate file SHA-256 values. They differ from the per-approval digest. A blocked status on the old file is expected.

```sh
TOOL=/opt/zoebuild-billing-approval-tools/approval.py
sudo python3 -I -B "$TOOL" status
sudo python3 -I -B "$TOOL" digest --candidate "$CANDIDATE"
```

6. Preflight enrollment using the reviewed, locally available main image pinned as `ghcr.io/<owner>/zoeskoul-zoebuild@sha256:<digest>`. The optional validator-image path permits validation before replacing a V16d.3d consumer. It disables networking, pulls and host mounts for that disposable validator. Without this option, validation uses the existing compatible `zoebuild-web-zoebuild-1` container. The host still needs provider documentation access.

```sh
sudo python3 -I -B "$TOOL" enroll --candidate "$CANDIDATE" \
  --current-sha256 "$CURRENT_SHA" --candidate-sha256 "$CANDIDATE_SHA" \
  --validator-image "$VERIFIED_MAIN_IMAGE"
```

7. Require successful authoritative checks for every selected profile. Review dry-run results before the owner separately authorizes activation. Only the operator can repeat the exact enrollment with `--confirm-reviewed`. It rechecks proof before publication. Older parsers reject the extension. Coordinate the protected file, measured environment, compatible web, generation and related workers and preflight in one controlled release. Never run old and new spending implementations against a shared degraded budget. Schema 2 conversion is optional.
8. Confirm all consumers see the same registry digest, markers, account fingerprints, control measurements, database and compatible image. Verify result writer and historical decryption keys, scope-specific readiness, checkout independence, paid recovery and the normal worker preflight. Use authorized, bounded live acceptance before opening affected dispatch. Avoid replaying any held execution.
9. Install the supplied verification service and timer alongside the existing read-only expiry monitor under the operator's systemd procedure. Inspect the units, file ownership, identity and paths before enabling either timer. The persistent hourly timer runs `verify --publish` only for due checks. The single-shot service has a 600-second bound. A manual `verify` with no publish flag is a dry run of due checks. No daemon or customer-request network probe is required. Validate successful journal and alert delivery and test rollback.

For targeted re-review, use the same enrollment procedure on just the affected entries. Refresh the actual control evidence and references, preserve unaffected approvals and obtain a new seal. A new machine observation alone cannot clear a revoked or changed approval. A missing source, ambiguous documentation or opaque historical record is a reason to stop, investigate and obtain genuine proof.

## Monitoring and incident response

Use the existing private `x-zoebuild-admin-monitor-secret` header over the protected channel. Never pass this secret, evidence references, digests of credentials or provider response bodies to customers. The runtime-readiness schema is unchanged.

- `/api/internal/admin/readiness?scope=billing` returns the v1 summary. `expiresAt` is the earliest explicit contractual end or null. Treat `renewal_due` as an advance alert. Aggregate state is for operators only.
- `?scope=billing-detail` shows exact model, pricing version and validity, administrative review status, controls requiring review, source, last successful check, last attempt and outcome, scheduled eligibility, continuity end, limit, remaining degraded budget, safe rejection categories and affected operations. It queries the ledger during degradation. The authoritative spending decision happens inside the transaction. A read-only balance or availability view cannot reserve capacity.
- Run `approval.py status` for protected host calendar and digest checks. Exit values 0, 2, 3 and 4 indicate current, warning, contractual expiry and blocked or invalid respectively. The host cannot establish live worker credentials or wallet availability. Inspect all consumers separately.
- Alert at 80% of a verification interval, within 72 hours of contractual expiry or the administrative reminder, on degradation, an insufficient route ceiling, failed timer runs, drift, incident markers or unavailable ledger reads. Page on material changes, revoked approvals, missing keys and imminent hard stops. Verify external alert routing, disk space, retention, time synchronization and the next successful check. A monitor outage alone changes no spending decision.

## Local regression results

| Check | Result |
|---|---|
| ZoeBuild source suite | 5,302 passed, 50 skipped in 728 passing files. Includes old evidence, credentials, approval isolation, duration, exposure, free and paid paths, initial generation, editing, reconciliation, saved candidates and preview logic. |
| AI JSON, platform-server credits and billing, build routing | 491 passed, 30 skipped. Includes accounting, wallet, reservations, duplicate settlement, failure handling and exposure checks. |
| Runner build services and routes | 1,012 passed |
| Commercial preflight, live catalog and worker identity fixtures | 30 passed |
| Imported app compatibility | 5 passed, including local compilation, restoration and an actual local GET |
| Operator unit and filesystem protocol tests | 15 passed with simulated providers and a private filesystem fixture. Includes enrollment, empty evidence, change isolation, ambiguity, missed checks, competing lock, digest conflict, archive, atomic replace and incident denial. |
| Python to actual Node validator | Synthetic v1 and v2 renewals accepted, modified rates rejected for both. No provider or financial call. |
| Disposable PostgreSQL 18 via private socket | 2 tests passed. Ten simultaneous transactions for distinct wallets admitted exactly two 5,000 nano-USD ceilings into 10,000 nano-USD. Eight refused. Another price remained available. Working preview synchronization and revocation passed. |
| Static checks | ZoeBuild and platform-server typechecks passed. Isolated Next.js acceptance build compiled and generated all five static pages. No release image was built. |

The parallel test initially exposed a timezone conversion problem with a raw timestamp. The final code reads epoch milliseconds and explicitly compares UTC timestamps. The passing test uses real concurrent Prisma transactions and synthetic tables in an empty local cluster. To reproduce, opt into `ZOEBUILD_WORKING_PG=LOCAL_ONLY` only on a fresh isolated cluster with no TCP listener, private socket directory `/private/tmp/zoe-working-<random>`, port 57063 and database `zoe_working_test`. Run the ZoeBuild Vitest config with `textExposure.postgres.acceptance` and `zoeWorkingPreview.postgres.acceptance`. Discard the test cluster afterwards. Never point these tests at an application database.

## Acceptance limits and rollback

No live provider price, model, billing account, API credential, Stripe operation, customer wallet, worker fleet, production mount, Docker validator launch, systemd run or alert delivery was verified here. The source contracts were exercised with synthetic responses. Actual first-party coverage for Luna and DeepSeek remains unproven. If official pages lack required facts or change markup, automatic activation must stay blocked until reviewed source support exists. Offline validation cannot detect external account changes that leave the credential and supplied measurements unchanged. Audit provider notices and remeasure controls when they change. Prove database clock alignment, transaction isolation, lock latency, retention and service-level capacity under real load. Recheck initial generation, edit, HMR, candidate verification and paid result recovery on an authorized release.

V16d.3d working revisions, interactive previews, OJ 0.5.20 development, Vite production compilation, two effective preview slots, advisory browser verification, atomic promotion, media lifecycle, history, independent publication and hosting renewal remain in place. No changes enable Central Accounts, ordinary or standalone functional testing, AI browser debugging, autonomous repair, Learning, Student or Teacher development.

No database migration or backfill is needed. To roll back, pause new affected dispatches and the publishing timer. Retain incident markers, registry and evidence archives, locks, holds, receipts, result keys, checkpoints, encrypted journals and actor identities. Reconcile or isolate newer-provider receipts before downgrading to a release without that recovery path. Verify archived hashes and restore exact compatible bytes, permissions, configuration, tools and prior immutable image digests under the operator lock. Older binaries reject the verification extension and may enforce the old seven-day cutoff. Never roll back into a revoked, changed or expired authorization. Keep affected spending closed if rollback cannot safely admit it. Check per-process readiness, independent checkout, working candidates and original paid recovery before resuming.

## Changed files

- Added `V16D3F-RELEASE.md`
- Updated `apps/zoebuild/scripts/zoebuild-billing-approval-check.cjs`
- Updated `apps/zoebuild/src/app/api/internal/admin/readiness/route.test.ts`
- Updated `apps/zoebuild/src/app/api/internal/admin/readiness/route.ts`
- Updated `apps/zoebuild/src/lib/build/billingApprovalHealth.test.ts`
- Updated `apps/zoebuild/src/lib/build/billingApprovalHealth.ts`
- Updated `apps/zoebuild/src/lib/build/billingReadinessDetail.ts`
- Added `apps/zoebuild/src/lib/build/billingVerification.ts`
- Updated `apps/zoebuild/src/lib/build/boundedLunaEditReviewV12J16.test.ts`
- Updated `apps/zoebuild/src/lib/build/meteredAiJsonExecution.test.ts`
- Updated `apps/zoebuild/src/lib/build/meteredAiJsonExecution.ts`
- Updated `apps/zoebuild/src/lib/build/meteredZoeBuildPlanning.ts`
- Updated `apps/zoebuild/src/lib/build/productionAiBillingReadiness.ts`
- Updated `apps/zoebuild/src/lib/build/productionAiBillingRegistry.test.ts`
- Updated `apps/zoebuild/src/lib/build/productionAiBillingRegistry.ts`
- Updated `apps/zoebuild/src/lib/build/publishedModelPriceReviews.test.ts`
- Updated `apps/zoebuild/src/lib/build/publishedModelPriceReviews.ts`
- Updated `apps/zoebuild/src/lib/build/reviewedAiBillingRegistry.test.ts`
- Updated `apps/zoebuild/src/lib/build/reviewedAiBillingRegistry.ts`
- Updated `apps/zoebuild/src/lib/build/reviewedMediaPricing.test.ts`
- Updated `apps/zoebuild/src/lib/build/reviewedMediaPricing.ts`
- Updated `apps/zoebuild/src/lib/build/serverOwnedZoeBuildMetering.ts`
- Added `apps/zoebuild/src/lib/build/textExposure.postgres.acceptance.test.ts`
- Updated `apps/zoebuild/src/lib/build/v1LocalProjectTextBilling.ts`
- Updated `apps/zoebuild/src/lib/build/verifiedAiCreditReservationPolicy.test.ts`
- Updated `apps/zoebuild/src/lib/build/verifiedAiCreditReservationPolicy.ts`
- Updated `apps/zoebuild/src/lib/build/zoeBillingDiagnostic.ts`
- Updated `apps/zoebuild/src/lib/build/zoeConversationTransport.ts`
- Updated `apps/zoebuild/src/lib/build/zoeProductionBillingGate.ts`
- Updated `packages/platform-server/src/ai-credits/aiCreditLedger.ts`
- Added `packages/platform-server/src/ai-credits/textExposure.test.ts`
- Updated `zoe-infra/hosts/web/ZOEBUILD_DEPLOYMENT.md`
- Updated `zoe-infra/hosts/web/billing-approval/approval.py`
- Updated `zoe-infra/hosts/web/billing-approval/approval_test.py`
- Added `zoe-infra/hosts/web/billing-approval/zoebuild-approval-verification.service`
- Added `zoe-infra/hosts/web/billing-approval/zoebuild-approval-verification.timer`
