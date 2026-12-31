# V1I3A — scoped, non-secret production allocation binding

Prerequisite: accepted V1I2 commit `d4b25e0bc08fab958248009aee88a7d141371de0`, tree `fe4654f835b354991fb4c95c53a92f6250b02066`. Append migration 223; never rewrite migrations 1–222.

## Implemented boundary

The canonical `readOwnedProductionDatabaseBinding` still performs its existing platform identity, migration and saved-revision checks, allocation uniqueness, ready status and deterministic name validation. The private publication worker now passes its own durable admission UUID (task-local, revoked before release), exact command UUID, source version/digest and expected generation. A fixed, parameterized, security-definer function holds the existing project locks and checks the ticket, owner, private personal project, current saved revision, generation, canonical command and exact ready production resource/cluster. Failed commands require their exact still-pending publication. Lock failures and denied scopes fail closed. Successful row locks persist only for the existing short platform transaction. No external I/O is added inside it.

Only the dedicated worker is granted EXECUTE. The API cannot invoke it. Existing embedded calls keep their original coordinator path. Startup/readiness verifies the new EXECUTE boundary. No CodeProject UPDATE, BuildSecret access, new vault, resource mutation, application administrator access or customer DDL is granted by this increment. The function exposes no credentials or arbitrary SQL. The ticket is an exact live admission, not a SQL credential tied exclusively to one tenant; a compromised worker can still select other valid active commands. This is not tenant RLS, and existing role-wide BuildRun enforcement is unchanged.

## Acceptance

- Task-local ticket isolation under concurrency, nested API admission, detached callbacks and uncertain release.
- Existing unit/HTTP and application tests; Hosting publication forwards the actual ticket and exact attempt to the canonical reader; embedded behavior unchanged.
- Fresh 223-migration replay, original 222 checksums, restricted API/worker roles and earlier journal recovery tests.
- `database-binding-probe.ts`: owner creates synthetic ready journal entries through the canonical journal with a temporary random vault key. These are synthetic metadata only, with no physical application database, real credentials, or remote I/O. Dedicated worker reads the exact binding, receives only non-secret metadata, rejects unknown/released ticket, wrong owner/revision/operation/digest/generation/resource/cluster, canceled command and failed command without pending intent. A failed command with matching pending publication is accepted for the binding read only. API EXECUTE and direct worker CodeProject row locking and BuildSecret reads are denied. A concurrent transaction observes the actual project row lock, which releases after commit. The new fixture commands are seeded after the old supervisor tests so they cannot accidentally be executed.

## Still blocked

The shared coordinator's journal allocation/update path and credential resolver still use privileged project/secret locking, vault encryption, and the separate application-cluster administrator connection. Verification data copy, credential handoff, production migration/DDL, rollback and independent renewal are NOT qualified by this read-only binding increment. The worker is not yet a credential-free database lifecycle executor. V1I3B must isolate privileged operations behind a narrow trusted authority without exposing the shared master key or generic admin transport to Hosting. Do not grant broad table privileges or replace the existing coordinator to make those paths green. Actual isolated application-cluster acceptance and coordinated deployment remain mandatory.

`PRODUCTION_ACTIVATION=NOT_AUTHORIZED`
