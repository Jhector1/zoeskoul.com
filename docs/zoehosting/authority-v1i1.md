# V1I.1 — durable admission foundation (local candidate only)

Base: `436b7f538a1e1d963d63154bf07b76ad551270d5`. Main remains `65c030be59c40f4c63b11bd0d7a79243e05830af`.

The earlier source uses `ZOEHOSTING_MODE` to dispatch embedded or private operations but does not fence conflicting processes. This increment adds a single durable platform DB gate for the reviewed TanStack fenced Hosting entrypoints. The new migration preserves all 220 previous migration bytes. Initial mode is `embedded`, generation 1. `closed` admits neither mode, and `private` refuses the embedded lane. All transitions require an exact generation and previous mode; opening either lane requires zero admission tickets. The transition primitive is schema-owner-only; it is not wired into any production operator CLI.

Application entries: embedded publication route, embedded management POST, embedded domain command and provider-backed domain GET; private API publish/cancel/manage/domain/domains; private and embedded publication supervisor ticks (management and publication); private domain polling. The editor's read-only custom-domain link, committed history, ingress signer and independent renewal remain separate and are not routed through the gate. A Build remote publication source repair remains Build-owned; Hosting command admission is gated at the private server. The actual remote API never falls back to embedded writes.

Every guarded action receives a unique ticket from a committed standalone SQL statement. No transaction spans a provider request. The admission, close, release and reopen statements serialize through a short row lock. The exact runtime login and lane are checked; tables and mode changes are not granted to the runtime roles. Default ACLs on new objects are stripped. The runtime also refuses direct table privilege or mode-change privilege drift. The initial embedded role must be the canonical `zoeskoul_app` login; the dedicated API and worker retain their separate logins. Migration-owner and role membership must be verified on the target cluster. Do not grant the runtime migration-owner privileges.

The ticket counts only local admitted execution, not all business work or remote effects. Its normal release follows the awaited operation; durable publication and domain journals remain authoritative for lost provider replies. A crashed process or uncertain ticket admission/release can leave a durable ticket. There is no TTL, automatic cleanup, forced release or operator abandon command. A future recovery controller must reconcile the original writer, runtime, operation journal and external outcome before resolving such evidence. Do not delete tickets manually or infer drain from a zero count alone.

Private readiness now reflects the DB admission mode. Liveness and existing public traffic do not depend on it. API shutdown waits for active handlers even if a client disconnects, and domain shutdown waits for the currently running poll. A bounded process shutdown may still terminate a task; the persistent ticket remains an explicit blocker.

## Qualification still required

* Old images and any ungated direct SQL, static/native release or administrative entrypoint are not fenced by this primitive. A coordinated controller must exclude or safely stop old writers, verify exact service identity, and reconcile all relevant business journals before any mode change. Do not enable private mode on production. No production migration, role bootstrap or transition is authorized.
* Dedicated worker grant coverage, privilege narrowing and customer database lifecycle remain pending. This increment does not qualify those grants or implement the general cross-host controller, Storage/AI admission, HK3D or first enrollment.
* No automatic recovery of stale tickets is supplied. The next release-controller milestone must implement evidence-bound recovery and a reviewed transition strategy; an owner-only SQL primitive is not deployment authorization.
* Repeat the paired private admission benchmark; two short database statements per guarded operation add overhead, and the worker tick now records admission before its query. No performance parity claim for this increment.

## Local checks

`node --experimental-strip-types --test scripts/zoehosting/admission.test.mjs` tests the wrapper, unknown acknowledgements, closed admission and the real HTTP drain. `python3 -B scripts/zoehosting/authority-rehearsal.py` uses a new private Unix-socket-only PostgreSQL instance, with `ZOE_POSTGRES_BIN` from the canonical toolchain. It exercises role denial, inherited ACL stripping, drift, generation CAS, close/admit race and exact ticket release. `scripts/zoehosting/rehearse.sh` replays the complete current schema and selects private mode only inside its new synthetic local DB, before the previous private API probe. Run the affected application typechecks and Hosting/Build route and worker regression suites as well.

The historical `acceptance.md` results refer to the 220-migration candidate, not this increment. Its original manifest is available at the exact base commit. The current combined manifest includes migration 221. The Mail historical ledger verifier now explicitly recognizes both Hosting migrations without expanding the original 203-migration staging acceptance scope.

`PRODUCTION_ACTIVATION=NOT_AUTHORIZED`
