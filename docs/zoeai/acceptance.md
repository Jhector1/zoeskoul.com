# ZoeAI V1 local acceptance record

**Release decision — hold.** The implementation continues the 11 milestones through 715dac2df. This record supersedes the [earlier results](acceptance-715dac2.md). See the [capability matrix and security review](migration.md), [architecture](architecture.md), [inventory](inventory.tsv) and [runbook](runbook.md). No deployment, main integration, push, real provider spend, customer-data access or production database operation was performed.

| Gate | Status | Decision evidence |
|---|---|---|
| Architecture | Partial | Remote service turns and remote child execution pass. Parent coordination, cross-process continuation recovery and delegated product access still need acceptance. |
| Local implementation | Partial | Enabled regression tests below passed. Selected HMR, PostgreSQL, process and financial rehearsals passed. Remaining gaps are listed below. |
| Restored synthetic data | Passed locally | Nonempty custom dump, isolated restore, two migration files, privilege preflight, checksums, rollback and reapplication. |
| Restored customer data | Operator gate | A trusted sanitized archive, real ACL review, application and finance reconciliation are outstanding. |
| Containers | Blocked | Docker CLI and engine unavailable, no live socket and no Podman. Standalone Compose 2.38.2 parsed the five services. No image was built or published. |
| Staging | Not run | Requires approved infrastructure, production-like routing, owner-controlled artifacts and rollout authority. |
| Live providers | Not run | Requires separate vendor, price and spend approval. No live key was used. |
| Production readiness | Withheld | All mandatory gates and reviewed integration into main remain necessary. |

## Local regression results

Counts below describe individual runs. Several isolated runs overlap default suites. Adding the rows would double-count tests.

| Suite | Passed | Skipped | Notes |
|---|---:|---:|---|
| ZoeAI with PostgreSQL | 27 | 0 | Gateway, workers, scoped callbacks, browser agent, plan, conversation, Mail, media, saturation, execution interruption, revocation and replay |
| ZoeBuild | 5,428 | 52 | 742 test files, unchanged baseline skip identities |
| ZoeMail | 122 | 23 | Baseline 120 passed. Both added tests passed. |
| Accounts | 92 | 0 | Local regression |
| Payments | 145 | 21 | Default environment. Opt-in probes are separate. |
| Runner | 1,836 | 1 | Linux-only workspace accounting remains skipped on macOS |
| Shared AI, routing, credit and DB | 238 | 0 | Default tests, opt-in acceptance excluded |
| Managed binary application and Prisma | 48 | 0 | Disposable fresh cluster, existing historical migration reconciliation |
| Imported compatibility and Mail policy | 7 | 0 | Installed starter dependencies and local policy review |
| Build checkpoint, execution and working preview | 3 | 0 | Two suites on isolated PostgreSQL, including recovery and lease invalidation |
| Payments V22 | 2 + 29 + 9 | 0 | Merchant and funding, spend, settlement |
| Mail database and protocol harness | 1 + 1 + 11 + 125 + 1 + 1 | 1 + 20 | Multiple overlapping suites, including three protocol tests and separate logout and Accounts checks |
| Mail restricted exchange | 17 | 0 | Local HTTPS browser with isolated sessions |
| Final targeted Build checks | 29 | 1 | Pricing opt-in separately passed |

TypeScript passed for ZoeAI, ai-core, ai-client, ZoeBuild and ZoeMail. The [75-case ledger](baseline-skips.tsv) identifies each original skip and its disposition. 73 ran successfully in separate harnesses. The remaining two require a ClamAV daemon and an authorized existing Gemini video pilot. No new Build or Mail default skip was introduced. Payments and Runner environment-dependent skips are outside that original set. The default product suites do not cover every opt-in acceptance file.

## Browser and performance

[Raw browser timings](evidence/hmr.json) and [HTTP, worker and SQL samples](evidence/performance.json) are in milliseconds unless noted. The 960 × 540 Chromium screenshot shows the first staged edit before the later route proposal.

![North Pier Studio during generation](evidence/during-generation.png)

The same four deterministic model actions run in both cases. The local comparison invokes the compiled canonical agent in process, matching the earlier placement. Both arms use the durable child transport. This isolates the added workflow boundary and does not reproduce a historical deployment. One warmup per arm, including screenshot capture, is excluded. Five measured runs per arm used the same Vite document with explicit reset and verified document identity. The fixture rechecks ownership and runs Runner's development change validator before writing the staged file. It then waits for the visible title while the next model step remains outstanding. The final proposal also contains a nested route. This is a real browser and HMR trace with synthetic inference and a local development file writer. It does not exercise the authenticated production UI, hosted Runner sandbox, complete application verification, publishing or real provider token latency.

| Median | In process | Remote |
|---|---:|---:|
| First public progress delta | 31.8 | 58.1 |
| First project file write | 88.8 | 147.4 |
| Authorization, validation and write | 5.5 | 4.0 |
| Visible mutation | 123.6 | 177.6 |
| Completion | 191.4 | 333.7 |

The remote median added 54 ms to first visibility and 142.3 ms to total time. The slowest measured remote first change took 322.2 ms. Every remote change appeared before completion. This sample cannot establish absence of a material regression. The first token metric is a fixture summary delta. Public text JSON remains atomic.

The pooled loopback test measured p95 of 8.69 ms for internal HTTP, 12 ms inside the gateway, 13.48 ms through admission and 10.93 ms for the durable frame relay. Median child queue wait across 48 HMR dispatches was 4.5 ms, p95 was 10 ms. A forced expired-attempt maintenance sweep took 2.96 ms after the deadline was already past. The normal sweep interval is 30 seconds with a 10-second grace period.

For eight concurrent Build and eight Mail requests with synthetic provider delays of 100 and 5 ms, median completion was 327 and 207 ms respectively. Maximum observed was 391 and 223 ms. Six generation calls overlapped. The single test process used about 180 MiB peak RSS. The pool reached 10 clients and 15 waiting requests. PostgreSQL reported 281 additional commits, 2,435 buffer hits and 11 reads in the sampled interval. These counters include harness activity and asynchronous statistics. Separate tests saturate the application lane, service Mail and enforce a cross-lane provider limit. Service turns and pool pressure warrant production-like load testing, especially when Build and Mail share a provider cap.

## Database, finance and recovery

The canonical bootstrap verified all 206 checksums, ledger names, original index dependency order, zero schema diff and a repeat deploy with no pending migrations. The new files are attempts and workspace. The offline Mail ledger also expects the project catalog and both ZoeAI migrations. A standalone fresh run and a separate synthetic restore were performed. The synthetic schema was derived from the pinned pre-ZoeAI Prisma schema. It is distinct from a complete historical production dump.

The synthetic archive contains six users, active and revoked membership, permissions, two projects, a Mail tenant, mapped project and design, transcript lineage and two messages, an interrupted checkpoint, a generated media reference and job, wallet, lot, settled and held reservations, allocation and ledger entries and two provider request records including a usage digest. A private socket cluster restores it with pg_restore. The harness compares 29 table counts and aggregate content fingerprints, unlinked request counts and reservation totals across restore, transactional DDL reversal and migration. It checks 360 available, 100 reserved and 40 consumed synthetic units, interrupted step 4, three scoped access results, one eligible unsettled request and one private image. Historical records stay in place. Derived views make them available without copying or replaying paid work. The attempt queue must start empty.

The harness pins applied SQL in a local checksum table and refuses drift. Raw CREATE statements are not individually idempotent. Grants run twice. The non-owner principal can write queue state and cannot directly read or update the checked product and financial tables. The operator restore wrapper passed using a synthetic file only. The placeholder historical ciphertext is preserved as opaque data. Real checkpoint write and recovery, stream reconnect, revocation, unknown provider outcome holds and attempt tombstones are exercised separately. Retain additive tables and previous verified images on rollback. A full old-binary rollback against a customer restore is still outstanding.

The V22 settlement audit recorded 10 users, 7 reservations and 28 ledger entries. It used a generated local lab and no production balances. The older V18 rehearsal failed at its legacy configuration and webhook preconditions. Its original script was preserved. V22 passing does not certify V18 compatibility. Early Build mock failures, an invalid project scope in a plan test, an isolated alias failure and a Vite reset race were corrected and rerun. Container startup, live vendor performance, complete shared product journeys, all independent full website and app scenarios, external mail delivery and published-site preservation need separate release evidence.

## Additional operator and packaging checks

The first-tenant harness initially exposed the old staging boundary and an unset Compose executable. After updating the exact reviewed sequence and using the local standalone Compose parser, all **nine** PostgreSQL 17 enrollment and controller tests passed. The offline ledger self-test accepted three valid and rejected ten invalid reports. The generated two-image inventory passed and an extra image was rejected. The live and restore scripts returned status 2 without approval. Container validation returned status 3 with no Docker CLI. The app's filtered offline install initially exposed an unresolvable Build alias. The fix explicitly pins the analyzer alias in esbuild. A subsequent isolated process run on the final service code passed without a Build source directory present.

See [commands](commands.md) for the local reproduction sequence and [operator gates](runbook.md) for outstanding approvals. [Build case results](evidence/build-cases.tsv) list the full default test identities, outcomes and durations. Runtime logs, generated fixtures, credential files and database dumps are excluded from the source archive.
