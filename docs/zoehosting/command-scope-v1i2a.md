# V1I.2A — restricted Hosting command journal authority

Prerequisite: exact accepted V1I.1 tree `cdd40429d3ae4fb22ace4307bf9bfe09a78c4575`, with all 221 historical migrations unchanged. New append-only migration 222 is `20270102020000_zoehosting_command_scope`.

## Scope and motivation

The two dedicated Hosting logins previously had table-wide UPDATE on the shared BuildRun journal. This increment restricts UPDATE to the actual command fields, keeps immutable identity columns unmodifiable, and adds a database guard on INSERT/UPDATE/DELETE. Only `zoehosting_api` and `zoehosting_worker` sessions are subject to this guard; existing Build, Runner, AI and other sessions retain their established behavior. The guard validates canonical command IDs, project/owner binding, permitted operation/provider pairs and the presence of a durable admission for the appropriate role/lane. API callers can queue, requeue or cancel reviewed commands, but not mark execution success or write worker receipts. Shared verification journals require a matching publication allocation and attempt, not a normal editor/debug allocation. The existing journal CAS and business proof checks remain mandatory. The database guard does not replace them.

The admission check is role-wide (a connection pool does not carry an exact application ticket through every SQL statement), not a per-request SQL credential. This is not row-level tenant isolation for a compromised service login; trusted service code still binds authenticated tenant/project and operation scope. Do not grant membership in either service login. This guard does not fence older Build images or unrelated administrative writers, and cannot authorize a production mode change.

New startup/readiness observations check the exact dedicated login, forbidden role attributes and memberships, protected-table/column privilege drift, the command trigger and allowed journal grants. The API checks before accepting nonces; its background domain poll and private worker ticks check before admitting work. The embedded worker path is unchanged. API startup rejects database administrator and shared Build vault credentials as well as connection override variables. The existing source and worker storage identities remain distinct. No broad CodeProject or BuildSecret permission is added.

## Qualification still open

The canonical database lifecycle coordinator uses row locks on CodeProject and BuildSecret, requiring privileges the dedicated worker intentionally lacks. Its application-cluster provisioning and verification copy paths also use the shared Build master key and isolated database administrator transport. Do not fix these by granting unrestricted source writes, BuildSecret reads or a shared master key. The next bounded implementation must establish a reviewed scoped locking and database-credential authority (including existing development-to-verification copies, production allocation/recovery, and dedicated renewal), then exercise real isolated customer database lifecycle. Some current worker grants remain broader than strictly necessary. No change here to existing customer data or live deployment controller restrictions. First enrollment, private mode activation, legacy writer exclusion, abandoned-ticket recovery, full cross-host coordination, and HK3D remain unqualified.

On a fresh disposable cluster, `scripts/zoehosting/grants.sql` creates roles with the new column grants. An already created staging role with earlier table-level privileges needs a separately reviewed ACL reconciliation; startup intentionally refuses such drift. Do not run role bootstrap or migrations on production.

## Acceptance

- `scripts/zoehosting/database-privileges.test.mjs`: configuration and fail-closed observation tests (mocked query boundary).
- `scripts/zoehosting/rehearse.sh`: actual complete 222-migration replay and Prisma schema comparison, existing restricted private API/replay tests, and the new `worker-probe.ts` tests using actual role grants and real worker functions. The probe seeds synthetic completed publication/unpublish receipts and exercises receipt settlement/restart only, not external activation. It verifies guard-specific denials of unrelated journal writes, wrong owner, malformed identity, unrelated verification allocation and API attempts at worker completion; it also checks direct vault/source mutation denial and injected column privilege drift. No live Runner, DNS, R2, or SSH work is exercised.
- The baseline and candidate in the direct admission microbenchmark both now run with the same durable gate and command guard; numbers must not be treated as a comparison of different migration inventories. The API paired benchmark measures the added privilege observation and gate overhead. Full worker/provisioning latency and live public latency remain unmeasured.

`PRODUCTION_ACTIVATION=NOT_AUTHORIZED`
