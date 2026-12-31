# Historical ZoeStorage V1G local acceptance

Archived at df726f5a940b. For the current candidate see acceptance.md.

The candidate is available for independent review. Production remains unapproved. This report supersedes the earlier extraction evidence and skip list. Use the packaged history.txt for the exact tip and SHA256SUMS for the source archive, bundle and reports.

## Provenance

Work remained on feature/zoestorage-v1 in the isolated sibling worktree. The original integration parent is a51a11155aa015449f1ac570275622f698d21d52. At handoff HEAD was e2fa1eabe65a4d509162bb5f4c52bbce97033621. Twenty publication changes were present outside that commit. They were fingerprinted, verified, preserved and committed together as e46ff481b4591e6b6c4e67fd745c0f291f378172 before adding any new behavior. The final focused run also passed 173 publication and 41 adapter tests. The authenticated service, prior migrations and existing branch history were retained. The pre-change checkpoint ran 28 storage, 173 publication and 41 adapter tests.

## Test accounting

The table uses one full run per suite. It excludes overlapping targeted reruns, counts skips at the original selection boundary and includes the final Mail configuration and part fencing tests. Single test results, shell milestones, conservation checks and controller subtests use separate denominators.

| Vitest selection | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: |
| ZoeStorage | 33 | 0 | 0 |
| ZoeBuild | 5,453 | 0 | 51 |
| ZoeMail | 127 | 0 | 23 |
| ZoeAI with PostgreSQL | 81 | 0 | 0 |
| Accounts | 92 | 0 | 0 |
| Payments | 145 | 0 | 23 |
| Runner | 1,836 | 0 | 1 |
| Shared packages | 3,519 | 15 | 38 |
| Total | 11,286 | 15 | 136 |

**Of the 136 skips, 115 passed separately and 21 remain gated.** See gates.tsv for each name and reason. Of 15 shared failures, 5 are curriculum compiler tests, 9 learner workspace tests and 1 a learning runtime test. A separate archive of the original parent reproduced the same 15 case names in the 11 failing files with the same installed dependency environment. See baseline-failures.tsv. No changes were made to paused products. The broad shared run is still red.

The host controller discovery ran 565 methods. The first pass had four skips and errors and failures across 15 methods, including repeated failure-mode subtests. Rechecks used the standalone Compose CLI, loopback Caddy, a disposable enrollment DB and the canonical repository retention module in the offline hosted-stage fixture. The production lock and admission check remained intact. All previously failing methods passed. Two skipped methods passed separately. One new retention method also passed. The reconciled result is **564 passed, 0 failed and 2 gated** out of 566. These are the Linux x86_64 two-listener transition and root-owned forward-gateway fixture. A separate 48 housekeeper tests passed. Activation, failure injection, fresh review after interruption and rollback were simulated. No Docker daemon change was made.

## Verification record

* Node 22.23.1 and pnpm 10.33.0 ran the product suites. Build used its imported-project dependency fixture, four workers and the same 30-second test setting as the extraction review. Product defaults exclude separate acceptance files. The broad package Vitest run excluded *.acceptance.test.ts. The relevant isolated database files ran through their own guards. The curriculum prerequisites were built locally for module resolution. Typechecks passed for storage-core, storage-client, ZoeStorage, Build, Mail and AI. The offline production closure installed from the frozen lockfile and imported the service with no product package dependency.
* The PG17.12 fresh bootstrap verified 218/218 checksums, current schema and payment authority roles. All 18 payment tests passed, including the Square disconnect correction. The PG18.3 upgrade used the archived 206-migration baseline, nonempty synthetic state, dump and restore, two deploy passes, zero schema difference and 100 unchanged conservation checks. The prior 216 migration files compare byte-for-byte against the publication checkpoint. Only buffered authority and retirement were added after it. See migrations.sha256.
* scripts/zoestorage/rehearse.sh passed restricted login, replay, kill, corruption, revocation, original creation, parts, completion, inspection, range delivery, catalog, screenshots, publication, buffered writes, funded image, historical readback, derivatives, measurement, delayed writes, lost DELETE response, pin refusal, restart, tenant grants, inventory and Mail HTTP checks. The adoption fixture rolled back an interrupted application, adopted four rows and repeated without duplicates. The SQL report ran read-only. The optional provider cases used synthetic byte ports only.
* Separate PostgreSQL selections passed 48 managed binary and accounting tests, 35 resource, pricing, catalog and policy cases, two hosted domain/renewal tests, one standalone database journal test, three AI execution and preview cases, and nine web AI settlement cases. The tutoring index dependency reproduced on bare replay. The canonical bootstrap and explicit ordered rehearsal passed without rewriting historical SQL. Prepared disposable merchant fixtures applied the existing consent, custody and recurring prerequisites. Merchant and funding, subscription, recurring, vault and the 29-test spend selection passed. Build's Mail pricing check passed.
* Mail passed 11 SQL cases, business authorization, three protocol cases, real ClamAV recovery with local signatures, account login and logout fencing, outbox isolation, provisioning, paired-object restoration, historical pins, archive, and 1360 and 390 pixel Chrome flows with Redis restart. First-tenant enrollment separately verified all 218 hashes. A local wrapper used worktree scratch paths and equivalent path guards for fixtures that hardcode system temporary directories. Its final cleanup encountered an already removed temporary scanner test after the canonical browser script printed success. The remaining substitution was restored and checked byte for byte. No fixture path substitutions remain. AI architecture, the vault subprocess and Mail's first browser health probe timed out during overlapping runs and passed again with their original assertions and deadlines.

## Remaining acceptance

* The 21 gated cases are 17 production-shaped Mail exchanges blocked by the repository's active PG17 versus target PG18 guard, one Linux Runner disk check, one existing Gemini pilot record, one paid structured-output provider smoke, and one optional draft code-input golden fixture. The two OS-specific controller gates are separate. No live provider request, generated course or customer data was used.
* A real Docker build and runtime exercise, clean verified main provenance, production image digests, host privileges, ingress and egress, independent bucket IAM and restore verification, cross-host compatibility and live R2 reliability and performance remain operator gates. Verify the full direct-to-remote transition and rollback with release images and real permissions in a disposable environment first. Verify product-specific scenarios beyond the exercised fixtures, particularly leased video, reviewed orphan variants and the full project-deletion cursor on real adapters. No customer deletion is approved.
* Detailed measurements are in qualification.md. The component baseline predates the private service. The closest service comparison is the publication checkpoint. Synthetic loopback data cannot establish production tail latency or real R2 throughput.
* Use cutover.md for controller scope and recovery. Use hosting.md for the future consumer contract. No merge, push, deployment, production SSH, live database or R2 operation was performed.

## Reproduction

Use a clean feature checkout, the frozen workspace dependencies and the versions above. Run the package test scripts with pnpm --filter and run the guarded database selections in disposable instances. The storage upgrade harness requires a free loopback port 58438. Run bash scripts/zoestorage/rehearse.sh and bash scripts/zoestorage/closure.sh. Render-only controller tests require the standalone Compose and Caddy binaries. For release review, run bash scripts/zoestorage/release.sh from a clean checkout with the original parent available. It refuses an occupied output directory, verifies migration hashes, archives the exact commit twice and compares bytes, screens paths and verifies the incremental bundle and report checksums. Source packaging preserves the existing exclusions for .env files and the legacy SQL ZIP. The incremental bundle requires the original parent and includes the complete Git change set.
