# Archived verification through 715dac2df

See [current evidence](acceptance.md) for subsequent changes.

**Decision – hold activation.** This is a locally exercised migration branch. The full V1 acceptance criteria remain open. No production inspection, data copy, migration, activation, deployment, push or chargeable provider test was performed.

## Evidence

The [runbook](runbook.md) includes the commands. The local baseline was eedcc4b496d3f31a423621554d9be123f716d485. The environment included Node 23.11.0 and 22.23.1, pnpm 10.33.0 and Prisma 7.8.0. Node 22 was used for the final service checks. Development tests used fixture identities, temporary PostgreSQL clusters and fake provider traffic only.

| Suite | Baseline | Candidate |
|---|---|---|
| Build Vitest excluding opt-in acceptance | 5,428 passed, 52 skipped | 5,428 passed, 52 skipped on Node 22 |
| Mail Vitest | 120 passed, 23 skipped | 120 passed, 23 skipped |
| Shared ai-json, build-ai, build-routing and platform-server AI credits | 218 passed | 218 passed |
| ZoeAI service and architecture | New suite | 20 passed with socket PostgreSQL |
| TypeScript | No baseline comparison | Build, Mail, ai-client, ai-core and ZoeAI passed |
| Isolated dependency closure | New service | Frozen offline install, Prisma generation, db build, service typecheck and isolated Node 22 registry import passed |
| Workflow and Compose | New files | Ruby YAML syntax checks passed. No Docker engine available. |

The first local runs exposed missing compiled workspace dependencies, stale tests inspecting product source paths, a prompt argument missed during extraction, UTC fixture drift and an indirect dependency on the educational IDE. The branch now consumes Build's resource contracts directly. The updated prompt checks examine the canonical policy and generated prompts. Test skips and excluded acceptance suites are unverified.

The socket harness rehearses the migration against an **empty** schema generated from the pinned Prisma model, then verifies permissions using a non-owner role. The request tests use synthetic rows in a separate database. They cover forged signatures, nonce reuse, oversized requests, owner and revision checks, revoked account access, mismatched financial bindings, altered media, encrypted image chunks, poll lease identity, download acknowledgement, process startup and graceful drain, cross-tenant frame and cancellation denial, durable replay, queue isolation, provider limits, cancellation, typed partial receipts and deadline recovery. An expired running attempt simulates an abandoned claim. It does not demonstrate a full product restart after an external side effect.

## Performance

The original in-process adapter measured 0.525 ms p95 for a synthetic 4 KiB request using a fake fetch. This omits SQL, HTTP and product work. The new harness discards ten warm-up iterations and measures 50 sequential samples. The HTTP column includes a signed models request and nonce persistence. Gateway time covers admission including database work with an injected resolver. Submission includes the caller round trip. Relay starts with the first event read in flight, includes the durable append, and ends at the first received frame. The benchmark does not measure model time, product tools, HMR or real approval checks.

| Local p95 in milliseconds | HTTP | Gateway | Submission | Relay |
|---|---:|---:|---:|---:|
| Proposed targets under normal load | <10 | <50 | — | <20 |
| During concurrent verification, earlier notification build | 30.8 | 37 | 40.6 | 81.9 |
| Node 22, single client before worker wake-up changes | 8.4 | 5 | 12.2 | 9.6 |
| Node 22 during final Build regression | 14.4 | 44 | 51.8 | 26.2 |
| Node 22 with history rehearsal during Build regression | 16.6 | 51 | 54.1 | 31.2 |
| Node 22, final single client after Build finished | 6.4 | 10 | 13.4 | 13.0 |

The loaded samples missed HTTP and relay targets. One also missed the gateway target. The tests use different workloads and cannot establish production performance parity. Collect controlled concurrent traces across interactive chat, generation, media, Mail and a slow subscriber. Compare first token, first verified tool, first visible preview mutation, queue age, saturation, CPU, RSS and SQL pool wait on representative hosts. No unattended load test against a live service is authorized.

## Remaining acceptance gates

| Phase | Current evidence | Required before closing |
|---|---|---|
| V1A–E audit, routing and registry | Source inventory and migration matrix. Deterministic allowlist for ten capabilities with text, research and media dispatch. | Reconcile concurrent Mail changes, stale scripts, original provider fixtures, model limits and actual operator approval. Future consumers have no implied authorization. |
| V1F–J isolation, workflow, lanes, tools and streaming | Personal owner and project fences, shared tool selection, typed in-process domain ports, durable signed child requests and events. | Shared workspace and business membership proof, distinct product credentials, cross-product grants, project fairness under load, complete lifecycle linkage, authorized tool RPC, standalone conversation APIs and automated receipt recovery after product death. Automation, indexing and verification have no new workloads. |
| V1K Build | Extracted agent, prompts, context, pricing and remote inference paths. Existing working preview and publication gates remain. | The product still hosts the agent and parent checkpoint supervisor. Verify remote orchestration, real runner, initial and incremental multi-page edits, HMR before verification, repair, attachments, storage, browser, research, media import, cancellation and publication on staging. |
| V1L Mail | Shared Studio prompts, private project bridge, unchanged consent and delivery authority. | Exercise the coordinated Mail and Build services, new project catalog and tenant permissions, approval, suppression, campaign recovery and connected mailboxes under staging controls. No live sending or delivery acceptance. |
| V1M–O identity, finance, recovery, data | Existing Accounts proofs and AiCredit ledger, read-only projections, additive migration, failure and cursor tests. | Verify real entitlement service outages, pricing and budgets, exact paid usage, double settlement, unknown provider states, expiry and refund behavior across hosts. Rehearse restored data, backup rollback, key rotation, retention and export. No approved cross-provider paid failover. |
| V1P–S security, extensibility and operations | Internal API, bounded queues, scoped traces, deployment templates and [security review](architecture.md). | Independent security and egress review, service identity provisioning, role audit, capacity and load proof, distributed tracing through settlement, verified immutable images, health and rollback rehearsal. |
| V1T–V legacy, regression and release | Known SDK entry points and duplicate agent constructors removed from product runtime paths. Shared exports and source enforcement tests remain. | Finish remaining product workflow extraction, remove obsolete paths and deployment variables after parity, prove no bypass at runtime, run the unverified acceptance suites and obtain separate owner approval. Paused educational consumers were inventoried only. |

The [operator runbook](runbook.md) governs any later rollout. Only an accepted clean main revision may become a production source. A feature-branch bundle is a review artifact.


## Review revisions

The bundle lists the final documentation commit as its branch head. The implementation revisions below are in dependency order.

| Commit | Milestone |
|---|---|
| `9d6351008bd1f5e58f1dd9f719cfd8e816922571` | pin integration audit, capability ownership and baseline probe |
| `8955adb92fed77b61f88839cfacd4e10f4d8fd35` | extract shared AI policy, metering and providers and route product text through signed client |
| `f635197d7ca161795eb0848aacb29373bd21ddfc` | schedule single-use encrypted attempts and stream scoped durable events over private HTTP |
| `a340bdcbb01c609906f55b700a0921a8b192081e` | compose the project agent from typed Build domain operations |
| `e112e40cd2df4714bf67ff5a6a5c9d7386acdc77` | fence queued work by Accounts grants, project revision and request digest |
| `817db64971eea2f74f5222a8f5ac289b748bc25e` | execute funded image and video jobs through the durable media lane |
| `e94d4544c2e0fe61694402c10462574378addeac` | centralize tool selection and media policy, bind operation leases and recheck stream access |
| `304138564a6468a6eda6e83eecabefa475cf4d78` | share system prompts, redacted conversation snapshots and canonical Build resource limits |
| `c8810a1795780cc2d7b8f6b4e1b0fff9c3a113f5` | wake workers on commit, verify private image references and rehearse migration checks |
| `d551c8acbe7277b3a73be13f774a8733d1f73826` | add private service manifests and manual main-only candidate validation |
