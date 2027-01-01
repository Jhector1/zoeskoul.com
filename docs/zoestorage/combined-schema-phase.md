# Combined platform schema phase — 5e2cf009 candidate

This is an internal database phase, not an operator command or a qualification
of production activation. The V1A–V1E controller mutation gate remains intact.
It uses the existing canonical Prisma runner and candidate image, with no new
application image or separate migration ledger. The source inventory contains
224 migrations. The observed live baseline is exactly 203 applied migrations;
21 remain, starting at `20261230160000_zoemail_project_catalog`.

The new `platform_schema.migrate` and `platform_schema.provision` functions
are intended to be called by the same qualified activation transaction that
owns `deployment.lock`, the live cross-host writer fence, image admission,
role credentials and durable journal. Neither function is callable through
`deploy.sh`. The enclosing controller must not supply an invented fence or
journal. The staged image must have passed admission before its Prisma CLI
is run. The migration credential must come from the existing protected
migration authority; never use a product or superuser URL for Prisma.

The database phase checks the exact cluster, complete pinned migration
inventory, source in the candidate image, matching ledger checksums, and
restricted migration login. It writes a durable intent before invoking
Prisma. It never rewrites a migration ledger, retries a partially applied
migration, or resolves a failed migration. If all 224 migrations are applied
and the original dispatch intent is present, it can reconcile completion.
Unknown or partial outcomes stay fenced for forward recovery.

After successful migration, the second phase executes the pinned Storage,
AI, and Hosting grants in one PostgreSQL transaction, reuses AI's read-only
privilege preflight, sets SCRAM verifiers from the four prepared protected
password files, and verifies the four logins through the private DB network.
The enclosing controller must still run the product-specific readiness and
privilege checks, database conservation and workload/authority reconciliation
before admitting traffic. A failed grant dispatch is never blindly repeated.
No passwords or raw command output are written to the event journal.

The release is pinned to the original application candidate and migration
bytes. Controller-only changes do not require rebuilding that image. A
changed application release or migration set requires a new reviewed scope.

Remaining integration: a live, recoverable writer-fence transaction spanning
Payment, existing Build/Mail, Accounts/Web, Runner and Hosting, complete
runtime Compose/credential manifests and provider connectivity, occupied slot
reconciliation where required, Storage adoption/settlement, Hosting delegation
and authority transition, final release settlement and reopen. This phase is
not independently authorized to stop services or change production. Tests
exercise mocked command dispatch, ledger and role transitions, not a running
PostgreSQL or Docker engine.


## Hosting first enrollment handoff

The initial Hosting migration creates the `embedded` generation 1 gate. The
combined transaction must call `platform_schema.close_initial_hosting` after
verified migrations and grants, with its real cross-host writer fence held.
The phase uses the canonical Hosting transition SQL and commits an exact
receipt with the generation change. It refuses pending tickets, unexpected
mode/generation, partial migration or an uncertain previous dispatch.

For the first private Hosting startup only, Storage requires the closed
generation 2 snapshot before starting the cohort. It starts the two immutable
Hosting services without Compose `--wait` because their image healthcheck
intentionally returns unavailable while authority is closed. It still requires
both exact instances to pass `/preflight`, preserves container identity and
credential checks, and re-observes the gate. Other groups and ordinary
updates retain normal Docker health checks. Once Storage settles, the existing
Hosting open operation requires its independent reviewed evidence. It checks
the newly open generation and both real `/ready` endpoints after commit. A
failed post-open acceptance is not permission to replay or reverse the gate
change. The enclosing transaction must retain the external admission fence
until all acceptance checks pass.

These controller changes are offline tested. They do not implement the
remaining live cross-host writer fence, complete reviewed cohort manifest,
legacy recovery and independent product rollout integration. The existing
production mutation restriction is deliberately unchanged.

## Combined schema writer guard

`platform_writer_fence.capture` binds the current Web writer roster, approved
Mail manifest, retained PostgreSQL/renewal/Listmonk identities and the existing
Infra peer scope into the enclosing reviewed plan. `run_schema` invokes the
three existing database phases under repeated Web/Infra fence observations.
It requires exact stopped container identities, disabled restart policies,
clean Build worker/authority shutdown, no unexpected active peer on any of the
canonical database networks, no prepared transactions or unexpected sessions,
and an authenticated live Infra RPC with `fenced`, `phase_ready` and no active
operation. The retained renewal session is allowed only alongside the separate
canonical renewal handoff guard. It does not infer drain from connection counts.

This is an internal phase, not an operator command. The enclosing transaction
must hold deployment.lock, create the durable plan and journal, bind the actual
Mail tenant manifest and peer enrollment, perform and continuously verify the
public ingress and scheduler fences (including Mail, customer form routes and
Payment webhooks), reconcile durable workloads and retained renewal, and stop
all writers in the proper order. It must also implement the corresponding
replacement and forward recovery paths. Those operations remain outstanding;
no caller supplies a placeholder fence or lifts the Storage mutation gate.
The tests are synthetic host/DB/RPC fixtures; no production effect is asserted.

### Ordered writer shutdown

`platform_writer_fence.shutdown` is an internal operation of the combined
transaction, not an operator CLI. Capture the approved roster and each original
restart policy before closing ingress. The outer transaction must hold the
canonical lock and provide live ingress, jobs, retained-renewal, Infra and
workload guards throughout the shutdown. The event recorder must persist each
intent before returning and update the supplied event-name list.

Disable restart on the exact original container, then send SIGTERM only.
Producers stop before the payment and private Build authorities. PostgreSQL,
Listmonk and the independent hosted-renewal container remain running. If a
termination acknowledgement is lost, an exact clean exited state can reconcile
it; an uncertain running process requires review. No SIGKILL escalation or
container deletion is performed. The original restart policies are retained in
the approved plan for the enclosing recovery transaction.

The complete ingress/Infra orchestration, Storage transition adoption of this
stopped cohort, and candidate startup/recovery remain unqualified. Do not use
this operation alone to stop production or bypass the mutation gate.

### Combined public ingress phase

`platform_ingress.Edge` extends the existing inode-preserving Caddy reload
and loaded-config comparison. It takes protected original and fenced
Caddyfiles, adapts and validates both using the existing edge container,
and requires an approved plan binding both byte and adapted-document
hashes, the Mail manifest, the exact edge container and the scoped hosts.

The scope covers Web (including origin and optional www alias), Build,
Accounts, Payment and Mail. Only the handler of an exact, terminal host
route may change, to an unconditional 503. Unrelated routes, ordering,
TLS, log configuration and server settings must remain identical. A
preceding wildcard or hostless route that can intercept a target is
rejected. Customer website form bindings require a separate path-only
fence; this implementation refuses such manifests rather than fencing
entire customer sites. Private Build and Runner admission remain the
responsibility of the enclosing transaction.

The caller must hold the canonical deployment lock, provide the real
readiness guard and journal, and retain the reviewed Caddyfile pair.
`transition` journals intent, uses the existing Caddy reload mechanism,
reconciles an exact already-loaded or disk-staged result and verifies the
loaded state. Closure probes use only empty requests, including empty
webhook POSTs; reopening restores the exact original configuration only
after the enclosing candidate readiness guard succeeds. No standalone
mutation command is exposed. This phase is fixture-tested, not qualified
on the live Caddy configuration; a reviewed fenced Caddyfile and actual
cross-host orchestration are still required.

### Authenticated Infra phase adapter

`platform_infra.phase` submits `fence`, `replace`, and `open` through the
existing release-scoped routine peer RPC. The peer manifest and exact scope
must match the captured combined writer plan. The caller must already have
prepared and authorized the peer's routine plan; this adapter does not
install a peer, stage a Runner image, or grant mutation authority.

The enclosing controller must hold the deployment lock, bind its durable
journal and invoke phase-specific live Web, retained-renewal and workload
guards. The adapter records intent before submission, polls authenticated
status and records only exact completed phases. A lost acknowledgement is
reconciled by status; a still-new, blocked or interrupted peer after intent
requires operator review, never automatic resubmission. Replacement must
follow closure and opening must follow replacement. The `opened` proof has
`phase_ready=false` by design in the existing routine protocol. The schema
writer guard shares the same fenced-state predicate.

This is an internal adapter, not a combined release entry point. The actual
routine peer enrollment, combined release manifest, phase-specific workload
and scheduler guards, candidate startup and Storage settlement adoption are
still required before production activation. No live peer was contacted by
the fixture tests.

### First-enrollment candidate startup checkpoints

The existing Storage transition now records an ordered per-project startup
intent in its sealed state before issuing Compose `up`. It checks exact
admitted image IDs and the pre-dispatch stopped/absent container identities.
After a successful start it verifies the actual candidate using the existing
Storage, client and closed-Hosting probes and records the resulting container
IDs, start times and restart counters. Acceptance rechecks these identities
against the complete release roster.

Reentry to the same first-install activation while `applying` requires the
same review evidence. An already completed project is verified, not recreated.
An uncertain dispatch is reconciled only if every service in that project is
running with the admitted image and its expected configuration; partial or
missing outcomes remain fenced for forward review. A changed verified identity
or a new drain attempt after first-install startup begins is rejected. Existing
non-first-install recovery is unchanged. This is not a new operator entry
point: the enclosing controller must still supply the real ingress, workload,
financial, renewal, and cross-host guards. The production CLI mutation fence
remains in place. Tests use fixtures, not live Docker startup.

### Adopt the combined drain before migrations

Reserve and admit Storage and its consumer cohort while the legacy services
are healthy. After the enclosing writer shutdown has completed, the combined
schema guard adopts that already-stopped roster using the sealed Storage
reservation. Both admission receipts and the exact original container and
retained companion identities are rechecked, and all first-enrollment
containers must still be absent. The ordinary Storage drain is not invoked a
second time. The adopted challenge is durable and reused only for the same
plan and live fence; an ordinary drain receipt cannot impersonate it.

The `run_schema` adapter now requires the exact Storage plan, engine and
state path and performs this adoption before invoking Prisma. This does not
qualify the production entry point. Live manifest preparation, canonical
peer admission, public-shell replacement, Runner authorization and complete
cross-host transaction integration are still required. Tests simulate host
operations; no production service or database was modified.
