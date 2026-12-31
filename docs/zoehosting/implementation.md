# ZoeHosting V1 independent integration review

## Decision

The feature contains an implemented scoped authority path, local two-cluster acceptance and a reviewed gate controller. General cutover is unqualified. Do not activate, deploy, run production migrations, change grants or retire any existing writer from this package. Use the included release and recovery runbook. Existing embedded service remains the default.

The authoritative baseline is 65c030be59c40f4c63b11bd0d7a79243e05830af. The accepted staged tree d89f0236a53dacb96d5eea3f4ec3c47b9210dd5f was committed unchanged as b176aabb6b2b70065e7574e3fec04703718fa40b. The original Downloads log was inaccessible. The tree identity, checksum inventory and reruns are the evidence used here. See release.json for immutable candidate and tree identities and history.txt for the feature commits. The Git bundle requires the baseline. The source tarball stands alone.

## Scope delivered

- V1I3B routes an exact durable publication or management command through the existing TLS private Build authority. The worker and API do not receive app database administrator, shared vault, archive or Runner credentials. The existing platform coordinator, grants, credential callbacks, recovery, accounting, domain and provider paths remain in use. See security.md.
- V1I4 exercises real SCRAM platform roles and a separate PostgreSQL 18.3 application cluster over verified TLS. It exercises physical provisioning, independent verification, copy, encrypted recovery archive, verification retirement, initial migration, runtime login, duplicate DDL transaction failure, history and privilege verification, persistence, a cold restart, a second revision and further additive migration on the original allocation.
- The private TLS gateway settles a synthetic terminal command receipt with a simulated lost response. The handler rejects a repeated claim. Other probes cover foreign scope, invalid allocation, ticket pinning, stale snapshots and generations, journal isolation, API replay, worker restart, concurrent admissions, death of an admitted SQL client, reviewed reconciliation, backward and forward gate changes, and stale plan denial.
- The controller uses the canonical host deployment lock, protected review evidence, Storage release state, current and rollback image identities, independent preflight, exact PostgreSQL receipt and generation comparison. It performs no container removal or provider replay. The existing general Storage writer interlock is preserved.
- Migration 224 is append-only against all 223 accepted checksums. Fresh replay, repeat deployment, schema diff, populated upgrade, scoped grants and restoration into a second disposable database passed. The fresh bootstrap, Mail staging ledger, Prisma schema and checksum files were updated together.

## Acceptance evidence

| Suite | Passed | Skipped |
|---|---:|---:|
| ZoeBuild, excluding separate acceptance files | 5454 | 52 |
| Hosting | 9 | 0 |
| Hosting contracts and client | 4 | 0 |
| Admission and private privilege checks | 13 | 0 |
| Platform database coordinator, lifecycle, control plane and verification | 57 | 0 |
| Shared Build, configuration and Storage contracts | 401 | 0 |
| Storage service | 34 | 0 |
| PostgreSQL paid periods, domain pairs and renewal privileges | 28 | 0 |
| Signer, renewal, authority drain, identity and policy | 53 | 0 |
| Deployment, companion, compatibility and recovery controllers | 137 | 0 |
| Hosting transition review | 7 | 0 |
| Housekeeper and legacy writers | 123 | 0 |
| Image selection | 11 | 0 |
| Candidate provenance | 3 | 0 |
| Accounts | 92 | 0 |
| Payments | 145 | 23 |
| ZoeAI | 42 | 39 |
| ZoeMail | 127 | 23 |
| Runner | 1837 | 1 |
| **Total** | **8577** | **138** |

Counts exclude duplicate focused reruns, benchmarks and standalone PostgreSQL assertion markers. The separate authority harness reported **48 assertions and 16 admission race attempts** on this run. The earlier handoff reported 49. The current harness output is used without adding an assertion. Expected denial traces in full.log include privilege failures, stale scope errors and duplicate claims. The final success marker follows all assertions. A pg driver warning about simultaneous queries was observed in the existing concurrency exercises.

The evidence directory contains the individual runner summaries and database logs. scripts/zoehosting/local-checks.sh lists the local suite commands. The standard test runner’s skipped cases were not executed. PostgreSQL-specific billing, renewal and domain checks used the dedicated isolated harness. Local Next production-mode compilation, the six scoped typechecks, standalone image context smoke and Compose normalization are local validation only. No production release was built or published.

## Remaining gates

1. The private worker database path is demonstrated locally at the coordinator and terminal receipt boundaries. The full Runner, Storage, independent renewal, private/runtime host, domain and provider sequence has not been exercised as a single live deployment. A new signing key was used on the second start. Existing customer database passwords were preserved. In-place customer password rollover is outside the immutable allocation contract and remains unqualified.
2. Local process death and lost-response injection exercise ticket and receipt recovery. They do not establish safety under every possible provider crash, long-running worker kill or network partition. Require real peer drain and traffic continuity, provider rollback evidence and retained deployment recovery without rebuild in staging.
3. Docker Engine and its socket were unavailable. Linux image creation, container health and independent restarts, real host enforcement, peer coordination and GHCR provenance must be verified after owner-controlled integration. The existing Storage writer still rejects unqualified cohort changes. Initial production enrollment and the canonical image-slot handoff require separate qualification. Do not bypass this safety gate.
4. Main integration, post-merge checks, branch and worktree cleanup and production activation belong to the operator. None were performed. Main remained at the baseline. No live customer or infrastructure operations were performed.
