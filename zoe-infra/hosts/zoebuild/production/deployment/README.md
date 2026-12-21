# Canonical ZoeBuild deployment

This is the repository-owned durable deployment implementation. It consolidates reviewed staging, preparation, migration rehearsal and technical cutover for the current V1 release. `deploy` requires both exact plan hashes and explicit maintenance/no-auto-rollback approval. `activate` and `rollback` remain fail-closed. Technical activation is not final V1 customer acceptance.

## Commands

From the repository root:

```sh
D=zoe-infra/hosts/zoebuild/deploy.sh
bash "$D" self-test
bash "$D" catalog-status
bash "$D" prepare
bash "$D" status
bash "$D" logs
bash "$D" resume
```

`prepare` packages the exact hosting controller, verifies that source corresponds to the manifest, and submits one root-owned systemd job per host. SSH host-key checking is strict. The jobs run independently of the Mac terminal. `status` reports the persisted journal and whether the unit is active; `logs` prints the last 160 lines of the server-local log. If a host fails or reboots, `resume` submits the same package again; successful completed host preparations are retained, failed hosts revalidate all live prerequisites and redo their preparation. There is no unattended retry or automatic restart on boot. Do not run the former standalone preparation scripts concurrently.

The first release uses `deployment/release-v1.json`; any other reviewed manifest may be supplied as a second argument. The manifest contains immutable image references, expected source revision, exact production host identities, existing Compose pins and the hosting bundle hash. It contains no environment secrets. The initial manifest also pins the existing empty hosting executor and the prior controller/runtime; later releases with hosted workloads need an occupancy-aware upgrade adapter, not removal of those safeguards.

Local receipt: `~/.local/state/zoebuild-deploy/<source-sha>.json`. Server package, current journal, attempt journals and log: `/var/lib/zoebuild-deploy/runs/<package-sha>/`. A root-owned `flock` serializes all host deployment jobs. Failed and interrupted jobs are not treated as successful. Existing Compose files and images are not overwritten. Backups are root-only under `/var/backups/zoebuild-deploy-<role>-*`; archive readability and hashes are checked; the separate migration rehearsal performs the isolated restore drill.

## Full target activation contract

1. Resolve one reviewed manifest, check source and immutable registry digests. Build only missing release images in CI; never deploy a mutable `latest` tag.
2. Stage images on the right Docker engines, resolve existing service-specific Compose layers including profiles, verify live configuration without logging secret values, check receiver/runtime parity and execute the non-spending worker release check.
3. Verify rootless runtime, both database identities, migration ledger, live configuration, backups and rollback images. Refresh backups and health/identity evidence immediately before activation. Inspect paid checkout/Stripe configuration, Shopify OAuth credentials, and production hosting readiness before changing commercial switches.
4. Take the deployment lock on both hosts; establish an admission barrier and drain durable generation/publication/preview operations. Do not stop unrelated platform or learning services. Recheck workload state under the barrier.
5. Apply only approved pending platform migrations via the existing migration authority and private network. Verify the ledger after the operation. Do not resolve, reset, or rewrite historical migrations. Never auto-restore a platform database over live customer writes.
6. Install the new controller into an immutable versioned directory. Upgrade the runtime policy, restricted SSH forced-command mapping and loopback gateway as a coordinated, reversible operation. Preserve grants, hosted data and all original customer DBs. The current initial-install script rejects existing divergent policies intentionally; an upgrade adapter must honor that contract.
7. Activate the matching Runner, private authority, generation worker, Web and ingress signer in dependency order using exact existing Compose layers and immutable image overlays. Verify each image identity, readiness, private network scope and service health before advancing. Preserve the receiver only if its source and runtime contracts match. Record each intended mutation and actual resulting container identity.
8. Run external HTTPS and private transport smoke tests, authenticated generation/edit/preview, R2 media, publication, unpublication, retained rollback, billing and ownership/isolation acceptance. Reopen customer admission only when safety gates permit. Record acceptance; distinguish technical smoke tests from authenticated commercial acceptance.
9. If a reversible service upgrade fails, reconcile actual host state and roll back only to a known compatible retained image/configuration. A migration or new customer writes may make blind rollback unsafe; stop for reviewed recovery rather than restore automatically. Preserve journals and diagnostics.
10. Only after acceptance promote the exact approved commit to main and tag the release. No automatic push or Git history rewrite from production.

The preparation job records evidence, **not** authorization to activate. The V1-only technical cutover adapter below consumes this existing preparation, the activation plans and migration authority evidence with explicit maintenance and forward-recovery authorization. The final customer acceptance, compatible rollback and automatic cleanup/promotion portions of the contract are not implemented. Existing `hosts/web/deploy-zoebuild.sh` and the initial hosting installer are preserved.

## Commercial selection

`catalog-status` inventories only safe configuration categories and immutable catalog binding counts. It does not approve, select or bind any revision. The existing candidate `zoebuild-live-catalog-release.cjs --review/--bind` is the authority for Stripe review and binding, subject to explicit operator approval. Keep live configuration unchanged until reviewed. The V1 manifest pins the existing Web-selected revision; preparation verifies the three exact expected package bindings against the read-only platform catalog inventory and rejects conflicting nonempty worker values. The candidate worker `--release-check` invokes Web checkout selection policy, whereas its normal `--run` mode does not invoke that check. Preparation supplies only `ZOEBUILD_V1_LIVE_REVISION_ID` and `LEARNOIR_STRIPE_SECRET_KEY` from the already verified Web Compose environment to the temporary check container using a root-only transient override. Do not copy the remaining checkout configuration into the running worker or permanently expand its credential scope. The temporary file is removed and the check container is identity-checked on cleanup. No secret values are written into the manifest, journal or logs. This does not verify Stripe prices/portal externally or authorize live charging. Future commercial approval and live activation must separately verify Web checkout and any genuine service-specific billing requirements. The preparation job retains the strict worker release check. Do not use direct Runner or Web activation as a workaround. Existing host helper scripts remain available for their original scope pending validation of the coordinated activation adapter.

## Shared image retention policy

`zoe-infra/production/image_retention.py` is the shared retention planner and
rootful routine-deployment executor. Normal steady state is current plus the
previous verified production image, with the incoming candidate kept during
staging. The two-image target is not a destructive hard cap: historical
recovery references, all running/stopped containers, cross-repository aliases,
active renewal handoff references and still-valid staged/bound candidates are
protected. No image is selected by age or mutable tag.

`bash zoe-infra/hosts/zoebuild/deploy.sh cleanup --dry-run` produces an
executable-eligibility review and actual Docker filesystem/storage totals.
Omit `--dry-run` to apply the guarded plan under the canonical deployment lock.
The executor requires a root-owned, content-addressed prepared receipt and
terminal routine journal, exact current container identity, a healthy live
service, and an immutable locally available predecessor. Infra also requires
matching Web acceptance over authenticated operator transport. Missing or
ambiguous evidence skips or blocks cleanup. Each removal is revalidated and
audited at `/var/lib/zoebuild-deploy/image-retention-audit.jsonl`; Docker is
called by full image ID without force, with parent pruning disabled. Refused
removals are reported; shared layers mean summed image sizes are not reclaimable
bytes. Actual free space is measured before and after.

Routine `update-stage` attempts cleanup after validating the accepted source
and before pulling, and foreground `update-activate` attempts cleanup after the
existing successful terminal monitor. A detached update runs the same cleanup
on successful `update-wait`; it does not yet have unattended post-activation
cleanup. Failed activation does not run post-deployment cleanup. Any cleanup
failure is reported without weakening staging or activation safeguards.

Scope: ZoeBuild app, signer, rootful Runner and shared Web when their own
accepted routine evidence is sufficient. Runner/shared Web families with
additional container consumers are skipped until their rollback contracts
are enrolled. Customer-hosted runtimes, rootless executors, Learning and
other legacy deployment entrypoints are not authorized for removal by this
adapter; they still require their own proven retention adapters. No volume,
container, database or Docker-wide prune operation is performed.

## Recover a failed submission before installation

`status` and `logs` report `not-installed` even if the bootstrap failed before creating a run directory. If corrected deployment tooling produces a new package hash, `prepare --replace-unsubmitted OLD_RUN_ID` may replace the local receipt only after both hosts prove the exact old run directory and systemd unit do not exist. The old receipt is archived before the replacement is recorded. This is not an upgrade mechanism for installed, running or previously prepared runs; those require reconciliation. Do not delete receipts or server journals to force a retry. The bootstrap can run from a shallow SSH temporary directory without the shared retention module; the actual installed package still includes it.

## Activation plan from a prepared run

`bash zoe-infra/hosts/zoebuild/deploy.sh activation-plan` operates on the existing
local receipt and both installed prepared journals. It does not repackage,
resubmit, or overwrite the accepted preparation. The release-specific
`activation-v1.json` pins the candidate migration source and exact allowed
pending migration. Other release manifests need their matching activation spec.
The plan verifies current configuration and backup integrity, resolves both
image-only candidate and rollback Compose overlays for each affected service,
checks the candidate migration bytes and current read-only platform ledger,
counts sampled workloads, checks the migration authority descriptor, and
resolves the immutable controller destination, runtime policy, restricted SSH
command and gateway unit switch. No secret values or raw SSH keys are stored
in the plan. Each host retains a content-addressed activation-plan JSON next
to its prepared journal. Plan completion is not authorization, a workload
admission fence, proof of rollback compatibility, a live Stripe or Shopify
acceptance, or a completed migration. No live service is replaced and no
images are deleted by planning. The explicit V1 technical `deploy` described below is a separate command; `activate` and `rollback` remain blocked.
Do not run `prepare` or `resume` for the old installed run after changing
tooling: its package hash is intentionally immutable.

## Migration rehearsal on the prepared Web host

`deploy.sh migration-rehearsal --plan-sha WEB_PLAN_SHA256` uses the existing
prepared run and exact content-addressed Web activation plan. It submits a
separate systemd job, with a persisted rehearsal journal in that run directory.
`deploy.sh rehearsal-status --plan-sha WEB_PLAN_SHA256` reports progress and
any interrupted phase. Repeating submission after failure reconciles only its
own identified temporary container before retrying. It never replaces the
prepared run receipt. The PostgreSQL backup is restored into a new PostgreSQL
17 container using the installed platform PG image, an anonymous data volume,
no network, no ports, and no live credentials. Disk and memory checks bound
resource use. It checks the restored ledger against the candidate image bytes,
executes the exact pending SQL on the clone, verifies resource/vault records
unchanged and exercises the retirement evidence guard. The clone and its
anonymous volume are removed after the rehearsal, including on ordinary
failure. No production migration entry is written. This restore omits original
ACLs and ownership; it does not prove migration-role privileges, point-in-time
recovery, or old application protocol compatibility. A live Fly resource must
not be deleted to make an idle check pass. Automatic rollback
remain blocked; the changed retirement protocol makes blind rollback unsafe.

## Real production migration authority

After a successful isolated restore/rehearsal, `deploy.sh migration-authority
--plan-sha WEB_PLAN_SHA` verifies the original prepared run and rehearsal
journal, rechecks the live pending ledger, and connects from the pinned
candidate application image on the existing internal platform DB network
using the existing `zoeskoul_migrate` descriptor. The session performs a
read-only transaction: verify server, user, schema CREATE/USAGE, PL/pgSQL
USAGE, ownership authority for replacing the existing guard, resource table
lock privileges, and migration ledger privileges. It checks that Prisma CLI
and schema files are present, not that Prisma migration execution will succeed.
Only safe boolean results and aggregate connection counts are printed. The
credential stays on the Web host and is passed to the one-off process via
stdin. Evidence is written alongside the existing immutable preparation and
rehearsal records. This check neither establishes a global admission barrier
nor proves rollback compatibility, applies a migration, or changes a service.

The authority probe returns one PostgreSQL JSON object to preserve native
boolean and integer types. Before validating it, the engine prints the seven
identity check booleans and result types (not raw server values or credentials).
A failed identity names its precise field(s); all checks remain mandatory.

The existing `hosts/web/db17-operations.md` documents owner-effective
migration access, and `hosts/web/restore-postgres.sh` names `zoeskoul_owner`
as the database owner. The migration login must remain `zoeskoul_migrate`;
the effective role may be that login or exactly `zoeskoul_owner`. The live
probe additionally requires that the database is owned by `zoeskoul_owner`,
the login has SET authority for that owner, and neither session nor effective
role is superuser, CREATEROLE, replication, or BYPASSRLS. All original
connection and object privilege checks remain mandatory. No SET ROLE, ALTER
ROLE, GRANT, or database changes are performed by this check. Unexpected
roles remain blocked, and the diagnostic prints only allowlisted role modes.

The migration authority check also identifies the existing public Fly resource
retirement guard by its exact historical function-body SHA-256, zero-argument
function shape, invoker security and single enabled row trigger on BuildResource.
It reports only allowlisted owner classifications, hash and boolean metadata.
Missing or drifted definitions and unrelated owners are not treated as migration
approval. The previous migration checksum is unchanged. No ownership repair,
role grants, or production migration is performed by this diagnostic.

### Historical guard ownership repair

`deploy.sh repair-migration-guard-owner --plan-sha <web-plan>` is an explicit
one-object maintenance operation. It reuses the prepared run and passed restore
rehearsal, verifies all other migration privileges, requires the exact historical
guard body and trigger, default ACL, owner `postgres`, and documented effective
role `zoeskoul_owner`. The existing local PostgreSQL admin session performs one
transactional `ALTER FUNCTION ... OWNER TO zoeskoul_owner` with short lock and
statement timeouts. Cluster identity, full applied ledger, function OID, body,
trigger and ACL are checked in the transaction. A fresh migration-login probe
verifies the resulting authority. A separate root-only journal records the
operation. If interrupted after commit, rerun the same explicit command to verify
the already canonical owner. A failed SQL transaction does not change ownership.
No grants, other object changes, schema migration, automatic rollback, service
restart or production activation are authorized. No broad ownership reassignment.

## Internal cutover operations

`cutover_operations.py` implements actual scoped Docker Compose creation of a
stopped candidate, exact-container startup and Docker health checks, and Prisma
migration execution using the existing private-network migration credential
contract. The module is not a public command. A durable coordinator must hold
both deployment locks, implement a real admission barrier, freshly validate
migration privileges and backups, provide write-ahead journal callbacks and
verify the cross-host fence before invoking these operations. The module does
not implement the coordinator, hosting policy/SSH switch, Runner marker mount,
customer acceptance, rollback compatibility, or automatic cleanup. No operation
is invoked by `prepare`, `status` or `self-test` on production. The explicit technical cutover coordinator below invokes these adapters only after approval and live checks.
No automatic retry after a Prisma error; reconcile the exact ledger first.
Candidate/rollback Compose overlays must be durable and scoped to the target
service. Docker health alone is not customer acceptance. These adapters have
local mocked tests only; they have not been run against Docker or PostgreSQL.

### Candidate Runner admission and shared platform boundary

The reviewed running shared Web revision `01cc60ed6c6fa57208646e95375d8f8e2c801aa6`
contains shared Stripe reconciliation (`apps/web/src/app/api/stripe/webhook/route.ts`,
`apps/web/src/lib/billing/stripeWebhookReconciliation.ts`,
`apps/web/src/lib/billing/zoeBuildV1PaidInvoice.server.ts`) and generation
identity registration/revocation (`apps/web/src/lib/auth/buildHandoffStore.ts`,
`packages/db/src/zoeGenerationAuthority.ts`). Generic IDE mutations use
`genericCodeProjectWhere = {buildProject: {is: null}}` from
`packages/platform-server/src/projects/saveCodeProject.ts`. The reviewed Web
routes did not show direct Fly resource lifecycle or generation-dispatch writes.
This is a static source review, not proof of all runtime clients or indirect
SQL writes. Do not disable the shared Web, Stripe webhooks or account revocation
as a blanket admission fence, and do not globally make the platform DB read-only.
The cutover coordinator still needs to fence dedicated ZoeBuild ingress and
internal writers, verify actual workload drain, and recheck the migration ledger.

The candidate Runner's existing `zoebuildPreviewAdmission.ts` requires an
operator-owned empty file at `/run/zoebuild-preview-admission/open`. Missing
marker means closed. The existing prepared activation plan describes the image
change only and is kept immutable. `runner_admission.py` derives the narrow
candidate-only addition of a read-only bind mount from persistent root-owned
`/var/lib/zoebuild-deploy/runner-admission` with `create_host_path: false`.
The internal stopped-create operation compares the full resolved Compose
configuration and allows only this mount plus the planned candidate image and
pull policy. The mount is not added to rollback or other service overlays.
The candidate starts closed; authenticated `/health` must observe the same
closed state (ordinary `/healthz` does not prove admission). Opening or closing
requires a coordinator authorization callback, exact candidate container ID,
verified mount and write-ahead journal callback. Opening fails closed if the
runtime observation fails. Marker state persists across a host reboot; a future
coordinator must reconcile its journal and explicitly close/open as required.
This code does not authorize cutover or provide a cross-host fence for the old
Runner, which is not assumed to implement the new marker. The explicit technical cutover below invokes these operations. The actual Docker mount and endpoint checks remain to be validated during controlled candidate activation.

## Release-scoped coordinator transport and hosting switch

The one-time `coordinator-enroll --web-plan-sha WEB --infra-plan-sha INFRA`
command binds a dedicated Web-host root-only Ed25519 identity to the exact
prepared release and both content-addressed plans. It uses the existing Mac
operator SSH connection with strict host-key checking to obtain the Infra
host's Ed25519 public host key. The Infra operator account receives one
additional `from=WEB_ADDRESS,restrict,command=...` authorized-key entry,
with the existing keys and options preserved. An exact-command sudoers
entry allows only the root-owned Python endpoint, not a shell or arbitrary
arguments. The endpoint is release-scoped and only accepts `prepared-proof`
with a fresh challenge. No application or hosting SSH credential is reused.
The Web private key stays root-only in the Web host's existing prepared-run
state directory. No application container receives that key. This enrollment
changes SSH authorization and sudoers metadata; it does not restart sshd or
mutate application services, database records or images. Reruns preserve
existing matching keys and refuse conflicting state. If the actual egress
address differs from the manifest Web address, the restricted key fails
closed; do not remove its source restriction to work around that failure.

`coordinator-peer-status --web-plan-sha WEB --infra-plan-sha INFRA` performs
the authenticated challenge again without installing a new key. This is
transport evidence only, not a workload fence or production authorization.
`coordinator-revoke --web-plan-sha WEB --infra-plan-sha INFRA` removes only
the matching restricted Infra key and exact sudoers rule, preserving the
root-only identity, enrollment files and verification evidence for audit.
These commands are scoped to the still-prepared run.
The enrolled initial endpoint has no mutating RPC. The technical cutover below installs a separate, exact-scope protocol for three ordered Infra phases. Once that protocol is installed, use `cutover-status` rather than the original proof-only `coordinator-peer-status`. The existing prepared journals remain immutable.

The internal `hosting_upgrade.py` adapter implements the actual V1 empty-executor
hosting switch using the exact accepted controller bundle and immutable plan:
retain the original policy, unit and restricted key bytes; install the controller
into the pinned immutable directory; validate the new systemd unit; stop only
the committed gateway; replace only the reviewed policy/unit/forced-command
files; verify the existing runtime guard and exact runtime image under the
publisher identity; start the gateway and verify its loopback listener and
unpublished-host denial. The coordinator must supply its live cross-host fence
and write-ahead journal before each mutation. Partial switches preserve the
original files and stop for explicit reconciliation. No automatic restoration,
customer resource deletion or data mutation is implemented. The adapter is
invoked only through the explicit technical cutover coordinator below.

## Explicit V1 technical cutover (not final customer acceptance)

```
deploy.sh deploy --web-plan-sha WEB --infra-plan-sha INFRA \
  --confirm-maintenance --accept-no-auto-rollback
deploy.sh cutover-status --web-plan-sha WEB --infra-plan-sha INFRA
```

This is an intentional production mutation and planned ZoeBuild outage. It is
restricted to the reviewed release and empty dedicated hosting executor; it
is not a generic upgrade path for hosts with published customer applications.
The four candidate images, preparation run, immutable plans, restored backup,
verified migration owner and authenticated peer enrollment are reused. It
requires the existing shared ZoeSkoul Web image revision and does not stop that
service, PostgreSQL or unrelated Runner pools. The original preparation receipt
is preserved. A separate local cutover receipt pins the exact code package.
Root verifies a deterministic archive and installs it into a root-only
content-addressed directory on each host. After both hosts pass current
preflight, the existing forced-command endpoint is replaced atomically with a
release- and code-scoped RPC; its old source is retained. No new key or general
shell authorization is introduced. Infra accepts only ordered fence, activate
and open submissions plus status; each mutating phase is a detached systemd
job and verifies its own persistent state. The Web coordinator is also detached
from Mac/SSH. Both hosts have fsynced write-ahead event journals and per-host
locks. A blocked/interrupted phase is NOT automatically replayed.

The coordinator verifies idle workloads, stops dedicated public Web admission,
allows already admitted backend work to drain, stops only exact original
worker/receiver/authority/signer containers, then fences the old dedicated
Runner with its rootless executor confirmed empty. It uses SIGTERM without
forced SIGKILL, disables automatic restart for old containers, rechecks actual
stopped identities and workloads, makes and verifies a fresh platform backup,
re-probes the restricted migration role, and executes the exact Prisma migration.
It verifies the ledger before hosting-controller and Runner activation.
Runner starts with its persistent admission marker closed. Service replacement
uses `compose up --no-start --no-deps --pull never --no-build` for one exact
service and immutable image, then starts only the verified container. It
starts authority/signer/worker, restores the same receiver, opens Runner and
starts public Web last. Final Docker health, authenticated Runner admission
and hosting gateway health must pass. The existing public ingress may return
an unavailable response during maintenance and may route Web as soon as it
starts; Docker health is not an authenticated end-to-end acceptance gate.
Existing commercial feature flags and secrets are preserved; the Shopify
flag remains disabled until separately validated.

The shared platform source review is static evidence for dedicated lifecycle
writers, not a proof that every external database client is fenced. The SQL
migration itself also takes the reviewed table lock. No global role revocation,
shared DB freeze, provider deletion, checkpoint deletion, old image deletion
or customer database restore is performed. A ready Fly resource is preserved.
The backup is retained with its post-owner-repair state. After migration begins,
old-image compatibility is not proven; the adapter deliberately does not
automatically restart old writers or restore the database, and a failed phase
can leave ZoeBuild unavailable until an operator reconciles the journal.
Do not rerun `deploy`, `prepare`, `resume`, manually restart old containers or
modify receipts after mutation begins. `cutover-status` reports both host
journals. Systemd tasks survive Mac disconnect, not an automatic host-reboot
resume. If a pre-submission install is interrupted, the same code receipt can
be reinstalled only while both host journals are new and original live
configuration matches. Other interrupted states require explicit reconciliation.

`technical-activation-passed` means infrastructure/Docker health, not V1 launch
acceptance. Authenticated customer generation, persisted data, preview, publish,
Shopify and Stripe fulfillment, compatible rollback, automatic two-version
cleanup, and main promotion remain separate acceptance work. This adapter
has local simulation/guard tests only and no live mutation acceptance yet.

### Recovery before technical cutover submission

A rejected installer may leave a code package and local cutover receipt but no
approval or journal. `cutover-recover-unsubmitted --web-plan-sha ...
--infra-plan-sha ...` checks both hosts under their deployment locks, requires
original services, absent cutover approval/journals/units and the proof-only
peer endpoint, then archives the local receipt. It never changes server code
or removes preparation evidence. It refuses any authorized or possibly
mutating attempt. Do not run concurrent deployment commands. Submit `deploy`
again only after recovery passes and during the approved maintenance window.

Runner admission preflight recognizes an existing pinned Compose bind at the
exact admission target, verifies its live mount parity, and accepts only the
canonical read-only candidate bind with all unrelated configuration preserved.
Any existing canonical open marker is closed only after the old Runner is
fenced; no original external mount source is modified. Unsupported mount types
and duplicate targets remain blocked.

### Recovery after the original ingress-signer stop timeout

`cutover-recover-pre-migration --web-plan-sha ... --infra-plan-sha ...`
submits a detached Web-only recovery job using the original installed cutover
package and receipt. It accepts only the exact failed signer-stop journal,
requires the original coordinator inactive, the authenticated infrastructure
state still `new`, exact 158/159 ledger and original stopped containers, and
refuses a changed migration outcome. It may forcibly terminate only the
original stateless signer if still running, then starts the five original Web
services and restores their recorded restart policies after health checks.
`cutover-recovery-status` with the same hashes reports its separate journal.
The failed cutover journal, receipt, approval and immutable packages are
preserved; do not resubmit deployment after recovery without an explicit
reviewed rearm procedure. No migration, database restore, image pruning or
infrastructure restart occurs. Future signer stops use a bounded 20-second
grace period; other stop policies remain unchanged. A recovery failure requires
journal reconciliation, not blind retries. This is scoped to the recorded V1
pre-migration failure, not post-migration rollback.


### Explicit retry after the verified pre-migration signer recovery

After `cutover-recovery-status` reports `recovered` and no active recovery unit,
`cutover-retry --web-plan-sha <web> --infra-plan-sha <infra>
--confirm-maintenance --accept-no-auto-rollback` authorizes a **new** V1 attempt,
not an in-place restart of the old journal. It verifies the original code
archive, exact blocked signer-timeout event history and successful five-service
recovery evidence; it rechecks original Web/Runner health and container IDs,
restart policies, the pending migration ledger, infrastructure plan, and the
absence of original infrastructure phase execution. The exact old endpoint
wrapper is preserved and switched to the new reviewed package under the
existing root-owned lock. The Web install/preflight precedes the peer switch;
submission authenticates the new peer before starting the durable job.

The local prior receipt is hard-linked to a `.recovered-<old-code>.json` archive
before the active receipt changes. Server-side original journals, approval,
recovery evidence and code are never rewritten. Each new package uses
`technical-cutover-attempt-<code-sha>.*` journals/approval/overlays and
code-specific systemd unit names. A separate retry authorization pins the
parent and retry digest on each host. Same-code pre-submission retries may
revalidate installation; a submitted or mutated attempt is never blindly
restarted. `cutover-status` follows the active receipt; the old recovery status
remains accessible with `cutover-recovery-status`. This adapter handles the
one verified recovered signer-timeout attempt, not arbitrary later failures.
If a new attempt is blocked after submission, preserve both journals and
reconcile its actual phase. No automatic retry, post-migration rollback,
customer acceptance or image cleanup is enabled.


### Runner lifecycle rehearsal and reviewed two-host recovery retry

The second production attempt timed out stopping the old Node PID 1 Runner,
while both rootless executors and every reported Runner workload counter were
empty. A separate incident tool restored the original Runner restart policy
without stopping it and restored the five original Web services. The new
coordinator recognizes that exact recovered attempt and preserves its code,
all previous journals and the recovery records. Other failed attempts remain
review-required. There is no generic automatic rollback or recovery after a
committed migration.

`cutover-lifecycle-rehearsal --web-plan-sha <web> --infra-plan-sha <infra>`
is a pre-maintenance action. It verifies the original recovered infra evidence,
original endpoint, existing production gate and authenticated idle counters,
old/candidate images and Compose plan. It then uses the exact old and candidate
Runner images for isolated Node-only fixtures with network none, no production
credentials/sockets, a read-only root filesystem, and a disposable admission
bind. It tests each image's actual admission module (open and closed marker),
bounded Docker stop and exact fixture cleanup. It checks the system container
inventory and original gate again and stores a proof bound to the immutable
package and prepared scope. This is not full Runner server integration testing;
it does not exercise actual production shutdown or candidate startup. No
production endpoint/approval/receipt replacement or activation is submitted.
A local proof records successful completion; infrastructure validates its own
root-owned proof independently. A failed rehearsal blocks the new retry.

At a subsequent explicitly authorized cutover, the old Web/worker/receiver/
authority retain protected shutdown; the signer has a 20-second grace. The
old Runner must use the verified existing read-only admission mount, root-owned
safe marker, authenticated typed counter schema, stable three consecutive zero
samples with both executors empty, and a fresh drain check before and after its
restart policy is disabled. Only then may Docker stop it with a 20-second grace.
The old marker remains closed across the migration and candidate switch. The
candidate still uses its canonical closed admission mount and is opened only at
the existing final activation boundary. A failure remains fail-closed; the
operator must reconcile the real phase, including any closed old marker, before
restarting any original service. The current reviewed empty-executor V1 adapter
is not a general live-hosted-workload upgrade system. No new application image
or change to existing prepared plan hashes is required by this patch.

### Routine update staging (argument-driven)

Use the existing canonical `deploy.sh`, with an explicit reviewed topology
manifest and exact source revision. Application-only, Runner-only and combined
staging are selected by the presence of the corresponding digest arguments:

```bash
deploy.sh update-stage "$BASELINE_MANIFEST" \
  --release-sha "$RELEASE_SHA" \
  --app-image "$APP_IMAGE" \
  --runner-image "$RUNNER_IMAGE"
```

Omit `--runner-image` for application-only staging; omit `--app-image` for
Runner-only staging. Supply complete immutable repository@sha256 references.
The checked-out source must match the candidate except for deployment tooling
and Markdown documentation under `docs/`. Image repository/component mapping,
SSH host verification, architecture, service roles and the admission boundary
are security contracts, not optional flags.

The staging phase reuses the existing host lock, image validation and Compose
image-only overlay planner. It records the current exact container IDs, prior
image digests, pinned Compose file hashes and retained service identities,
checks application schema and migration-file parity, and probes the existing
Runner admission mount and rootless executor. Its isolated Runner smoke does
not mount a Docker socket or connect to a network. It writes a content-addressed
staging proof under `/var/lib/zoebuild-deploy/update-staging/` on each selected
host. A staging proof is not activation authorization. No service is stopped,
no admission state is modified, no migration is run and no image is pruned.
Any unexpected existing inventory/configuration change blocks staging.

The original initial-cutover manifest is usable as topology authority only
while its reviewed base Compose layers remain unchanged. Additional live
layers must be root-owned and non-writable by group/others. Review the exact
staging proof rather than replacing old hashes automatically.

### Application-only update from an accepted initial cutover

`deploy.sh application-update-prepare "$BASELINE_MANIFEST" --release-sha
"$RELEASE_SHA" --app-image "$APP_IMAGE" --web-plan-sha ... --infra-plan-sha ...`
uses the completed initial cutover journal and exact current Compose layers
as its baseline. The historical coordinator digest is obtained from the
verified local receipt and checked on each host; it is no longer a constant
in the update adapter. The baseline revision comes from the manifest. The
candidate revision and image come from the CLI. The source scope remains
application-only. Preparation compares schema and migration bytes, checks the
fully applied ledger and reuses the existing non-dispatching worker release
check. Paused checkpoints are retained.

After reviewing the prepared plan, use `application-update-activate` with
the same baseline manifest, release SHA and image arguments, both original
host plan hashes, the actual `--plan-sha` returned by preparation,
`--confirm-maintenance` and `--accept-no-auto-rollback`. The preparation-tool
hash is computed from its actual source and bound to the reviewed plan. Use
`application-update-status` with the same arguments (without maintenance
flags). The detached Web job still stops the old Web and worker, temporarily
fences the existing receiver, replaces only authority, worker and Web, and
checks retained checkpoints before public startup. It performs no migration,
Runner update, image cleanup, automatic retry or rollback. Historical receipts
and their pinned installed code are not rewritten by this change.

**Scope limitation:** this activation adapter still requires the exact
accepted initial-cutover baseline. It does not yet reconcile subsequent
application/Runner updates or consume the new two-host staging proof for a
combined activation. Do not use it on a drifted baseline or attempt to bypass
its checks. Coordinated routine activation remains a separate implementation
and live-acceptance requirement within this same deployment engine. Historical
one-time migration/recovery pins remain intact. A technical activation receipt
is not customer acceptance or checkpoint rollback compatibility.

### Local application release build

`deploy.sh release-build --branch BRANCH --base BASE_SHA --manifest FILE
--manifest-sha SHA256 --message MESSAGE` verifies a reviewed source manifest
and every changed/staged/committed path, commits only that scope, pushes the
exact commit without force, dispatches the existing application-only native
HMR workflow, watches its exact run and returns the immutable app image digest.
It does not certify application tests, deploy services, run database migrations
or activate a Stripe catalog. Run local acceptance before using it. The
manifest and its hash must be independently reviewed, not produced from
unreviewed working-tree changes by this command.

Resume a clean committed release with `deploy.sh release-build --branch BRANCH
--revision RELEASE_SHA`. If multiple matching workflow runs exist or dispatch
has an uncertain outcome, use `--run-id RUN_ID` after verifying the run in
GitHub. With `--run-id`, the command only attaches to and verifies that run;
it never commits, pushes or dispatches. Receipts and a local lock live under
Git's common directory `zoebuild-release-build/`. A lost dispatch response is
not automatically retried. The returned digest is still subject to the existing
host staging image revision checks. Use `deploy.sh release-build-self-test` for
local mocked GitHub/registry tests (no network or production access).

Use `--commit-only` with the same reviewed manifest arguments to commit and
push the accepted source without invoking GitHub Actions or Docker. This is
for consolidating source candidates before a single final build. It cannot
be combined with `--revision`, `--run-id` or `--with-signer`.

For an ingress signer upgrade, pass `--with-signer` to the existing build
command (including when resuming a run). The existing workflow then builds
only the application and signer at the reviewed revision. It records both
immutable digests, verifies both build steps and requires Runner and hosted
runtime jobs to be skipped. The receipt binds build scope; an earlier
application-only receipt cannot be silently upgraded to include a signer at
the same revision. A retained digest is never overwritten on verification
failure. This is image preparation only: the new signer is not deployed,
its admission mount is not enrolled, and hosted-grant ownership is unchanged.
The canonical edge self-test also executes the existing ingress admission
fixture alongside the signer and Cloudflare Worker regressions.

### Current application identity discovery

`deploy.sh baseline-status "$BASELINE_MANIFEST"` reads the exact three running
application container identities and their Docker image metadata, without
requiring an assumed previous revision. It verifies the expected host and
Compose service labels and repeats inspection to reject observed drift. It
prints only IDs, repository digests, revision and health metadata, not
environment variables. A common immutable image and revision are printed
only when all three running services agree. Mixed images and ambiguous
digests are reported for operator review, not adopted as a new baseline.
This does not approve any deployment or verify migrations, secrets, provider
pricing or application functionality. The existing `update-media-status`
remains the strict expected-image readiness check. `baseline-status-self-test`
uses only local fixtures and is also included in `self-test`.

### Typed routine migration evidence (schema 2)

The existing `--migration-plan` accepts schema 1 unchanged and schema 2 with
`widened_columns` (integer to bigint only), `created_triggers` (table → trigger
name → zero-argument function name), `preserve_tables` (additional row
fingerprints), and `policy_transitions` (ordered versioned capability policy
revisions). An initial policy configuration is an object; subsequent or
existing-policy steps use explicit boolean JSON paths. These are evidence
contracts, not SQL execution instructions. Only the existing pinned append-only
Prisma migrations are executed. The clone and fenced production path compare
existing row fingerprints, preserve earlier policy revisions and unrelated
heads, compare each expected policy revision against the actual configuration
and publisher, and check the final heads. Widened columns and enabled trigger
identities are verified. The pre-migration authority probe includes required
ownership, trigger and policy DML privileges. Any discrepancy stops the
existing operation; no automatic migration retry or rollback is added.

A schema-2 plan must be explicitly reviewed and passed to `update-stage`,
`update-prepare`, and later binding/activation with identical contents. Keep
commercial catalog activation and provider acceptance separate. The typed gate
self-test uses mocked database query results; the canonical isolated clone
rehearsal is required for SQL and live database acceptance.

### Reviewed application runtime policy

Routine application-only updates may pass `--runtime-policy /path/to/reviewed.json`
through stage, prepare, bind, activation and subsequent status/rollback calls.
Allowed optional keys: `fly_max_gateways` (positive safe integer reflecting
operator-reviewed provider capacity), `multipart_customer_upload` and
`managed_replacement` (booleans). Only Web and generation-worker receive these
non-secret settings. Existing configuration, token scope, image identities,
migration scope and unrelated services are retained. Policy is part of the
immutable stage/preparation/coordinator identity; no policy change is applied
until explicit activation. Rollback uses the previous Compose configuration.

### Operator SSH transport and local receipt recovery

Use the canonical `deploy.sh` directly from an interactive terminal. Sudo remains
interactive; neither passwordless sudo nor credentials in environment variables
are introduced. The transport streams partial output directly to the controlling
terminal even when stdout is piped, while preserving stdout for existing receipt
consumers (a tee to the same terminal can show duplicate output). Strict host-key
verification remains mandatory. Connection establishment is bounded to 15 seconds,
keepalive loss to roughly 45 seconds, noninteractive commands to 60 seconds, SCP
to 300 seconds, and ordinary interactive commands to 1800 seconds. A recognized
standard sudo password prompt has a 120-second response deadline; other prompt
formats remain bounded by the command deadline. The routine monitor uses its own
reviewed deadline plus 120 seconds. Silent operations report progress every 30
seconds; Docker inspection and pulls are bounded to 60 and 1200 seconds respectively.
These are operator/client deadlines, not guarantees of remote cancellation.
On disconnect or timeout, inspect durable state before redispatch; never replay
an uncertain activation or rollback.

Successful stage and prepare calls automatically write a private local copy of
each host pin to `~/.local/state/zoebuild-deploy/update-receipts/`; successful
binding also records its coordinator pin and input preparation pins. These contain
only non-secret identities and hashes and are not activation authorization. The
remote receipt validation remains authoritative. No terminal input or arbitrary
remote output is written into these receipts.

Do not change a deployment package in the middle of a prepared or bound release:
its tool hash is part of the remote authority. Finish that release using the
original clean checkout, and use this transport for the next release.

Test the local transport without contacting either host:

```bash
bash zoe-infra/hosts/zoebuild/deploy.sh transport-self-test
```

### Automatic operator authentication

The canonical deployment engine defaults to automatic sudo renewal and
single-copy stdout. The one-time, explicitly reviewed sudoers Defaults policy
is `Defaults:deploy timestamp_type=global, timestamp_timeout=30` on both hosts.
It does not grant new commands or store a password, but other sessions of the
trusted `deploy` operator account can reuse that timestamp. Do not use a shared
service account or grant NOPASSWD for Python, Docker or shell.

```bash
D=zoe-infra/hosts/zoebuild/deploy.sh
M=zoe-infra/hosts/zoebuild/production/deployment/release-v1.json
# Only once per host, outside an active deployment:
bash "$D" operator-auth configure "$M" --confirm-shared-sudo-window
# Then run ordinary canonical deployment commands with reviewed pins.
# No begin or exports required. To invalidate cached sudo authorization:
bash "$D" operator-auth end "$M"
```

Before each direct privileged dispatch the engine verifies the SSH host key,
remote hostname and operator identity, runs `sudo -v` on a separate SSH PTY,
and sends the password prompt/output only to the operator terminal. Sudo
reuses or refreshes the existing server timestamp, prompting only if required.
The actual command runs once with `sudo -n`; a failure is never retried
implicitly. The automatic mode requires the global timestamp policy and an
interactive terminal. If cache reuse is unavailable, inspect authorization or
use `ZOEBUILD_DEPLOY_SUDO=interactive` for that invocation. Explicit `cached`
mode still uses noninteractive sudo without a renewal step. `operator-auth
begin`, `status`, and `end` remain available for deliberate preauthentication,
noninteractive timestamp verification and invalidation. Existing environment
overrides remain supported; unset them to return to the automatic defaults.

For long CI builds, opt in to a bounded renewal of the **existing** sudo
timestamps before the build starts:

```bash
bash "$D" release --new --keep-auth-during-build
```

The controller authenticates each host once on the operator terminal, then
refreshes the timestamps with noninteractive `sudo -n -v` every five minutes
while CI runs, for at most two hours. The renewal stops when the build exits,
on expiry or on the first failed refresh; the normal interactive preflight
remains the fallback. This option does not authorize activation, store a
password, add sudo grants, or change the 30-minute server timeout. The existing
shared timestamp is usable by other sessions of the trusted deploy account
during that window; use `operator-auth end` after deployment to clear it.

Normal stdout is emitted once, suitable for `tee`; use
`ZOEBUILD_DEPLOY_OUTPUT=mirror` if also displaying a redirected log is desired.
Explicit interactive fallback defaults to mirroring when redirected so its
password prompt is visible. Authentication, receipt pins, maintenance
confirmation, migration authorization and host identity remain separate.
Automatic renewal is not unattended approval, and does not change restricted
host-to-host peer dispatch or independent Cloudflare tooling. The timestamp
expires normally unless refreshed; `operator-auth end` clears it explicitly.
To remove the exact managed policy and invalidate all operator sudo timestamps,
run `bash "$D" operator-auth remove "$M" --confirm-shared-sudo-window` outside
an active release. A partial enrollment can be resumed explicitly.

### Shared Cloudflare preview edge candidate

`deploy.sh cloudflare-edge-self-test` exercises the Worker handler with a real
local Node signer and upstream HTTP fixture; tests include exact project host,
body bounds, no credential forwarding, native admission redirect and multiple
Set-Cookie preservation, cache bypass, old ingress parity and fail-closed
negative cases. HMR uses the existing separately authenticated Runner WSS
route: the current Fly HTTP transport and this candidate both reject upgrades.
No new WebSocket protocol is implemented in the Worker.

`deploy.sh cloudflare-edge-preflight [--provider]` is a local read-only inventory.
It reports exact PRIVATE PSL membership from the official current list and
bundled snapshot, the existing hosted domain overlap, optional active zone /
DNS / route / SaaS inventory. For `--provider`, use a scoped API token with read
permissions for Zone, DNS, Workers Routes and SSL/custom hostname inventory for
`zoebuild.site` and `zoeskoul.com`; never use a global key. The token is prompted
without echo and not stored or printed. No API writes or SSH access occur.
Unavailable permissions are not interpreted as absent resources.

The candidate Wrangler config deliberately has no routes, workers.dev or preview
URLs. Proposed origin `preview-origin.zoeskoul.com` is not an existing verified
DNS name. Future Tunnel setup must preserve its Host at the internal signer and
never expose the signer directly to the public internet. A new distinct random
64-hex-character secret must be provided through protected Worker/host secret
configuration. The Pages signer reads the master from the reviewed protected
file mount described below; each Pages project receives only its own derived
`PREVIEW_EDGE_SECRET`. The Pages transport uses `pages.dev` and fixed origin
`preview-origin.zoeskoul.com`. Do not reuse any existing signer or Fly secret.
When the file enrollment flag is absent the signer keeps the existing ingress
behavior; nonempty legacy Cloudflare preview environment credentials are refused.
This tooling does not itself deploy a Worker, build the signer, create a tunnel,
or switch the app provider.

Do not attach a wildcard Worker route yet: release-v1.json already assigns
`zoebuild.site` to production publication. A single domain requires explicit
preview/published namespace separation, an inventory of existing reservations
(including canonical p- project labels), non-preview routing and collision
protection for future reservations. Alternatively review a distinct public
publication domain and migrate only with existing hostname preservation. Never
route arbitrary hostnames into the editor or private authority.

Before switching the canonical provider from Fly to managed-domain: exact
PRIVATE PSL admission in the official list and bundled snapshot, real browser
site/cookie isolation tests, reviewed shared-domain policy, DNS/TLS and Tunnel
origin authentication, no-cache and body/redirect acceptance, native grant
and two-tenant negative tests, existing Runner HMR reconnect, production
publication routing, receipt-bound release and rollback plan are all required.
The Worker has no authority to publish applications or allocate custom domains.
The existing publishing journal and committed hosted gateway must be extended
for verified customer hostname routing; do not create provider mappings before
durable ownership and published-release authority are established. Fly retirement
is a separate verified post-cutover operation; no project or DB deletion.

### Cloudflare connector-only enrollment

Use `deploy.sh cloudflare-tunnel-install --tunnel-id <UUID> --confirm-connector` from the operator terminal. Paste the dashboard Docker command or raw tunnel token at the hidden prompt; it is parsed, not executed. The connector is installed on the manifest Web host using the existing verified SSH transport, sudo, and deployment lock. The official versioned cloudflared image is resolved to a digest, the exact identity is retained, and the nonroot container uses a read-only token-file mount from a root-protected directory. No host port or application network is attached; the dedicated bridge and connector are the only new Docker resources. This is an outbound connection candidate, not a routing cutover. Create a new tunnel with no published routes before enrollment.

Use `deploy.sh cloudflare-tunnel-status --tunnel-id <UUID>` for read-only readiness and `deploy.sh cloudflare-tunnel-resume --tunnel-id <UUID> --confirm-connector` for the same retained identity after interruption. Neither command rotates a token or replaces an existing container. Drift or incomplete protected state is a fail-closed operator recovery case. An unknown remote outcome requires status before another action. Keep the existing development tunnel, Fly, production DNS, published routes, and fallback origin unchanged. Live `/ready` and the Cloudflare dashboard must both confirm connectivity; this does not establish authenticated preview or public hosting acceptance. `cloudflare-edge-self-test` includes connector fixtures.

### Existing publication origin inventory

Use `deploy.sh cloudflare-origin-inventory --tunnel-id <production-tunnel-id>` to inspect the existing loopback committed gateway and enrolled connector, plus the platform's latest publication command, database and private-runtime status. No publication replay, configuration changes or provider writes. The gateway stays on Infra; the connector stays on Web. Do not route a wildcard or set the SaaS fallback until a restricted inter-host origin path and committed-route live acceptance are verified. Existing hostname reservations remain authoritative; new reservations exclude shared edge labels and preview prefixes.


### Private committed-site origin (Cloudflare connector)

Use the canonical entrypoint from the operator checkout:

```bash
bash zoe-infra/hosts/zoebuild/deploy.sh cloudflare-edge-self-test
bash zoe-infra/hosts/zoebuild/deploy.sh cloudflare-origin-transport-install \
  --tunnel-id <existing-tunnel-uuid> --confirm
bash zoe-infra/hosts/zoebuild/deploy.sh cloudflare-origin-transport-status \
  --tunnel-id <existing-tunnel-uuid>
bash zoe-infra/hosts/zoebuild/deploy.sh cloudflare-origin-inventory \
  --tunnel-id <existing-tunnel-uuid>
```

The confirmed install uses the existing deployment host manifest, interactive
SSH relay, existing trusted Infra host keys from the appdb transport and
the existing connector network. It creates a separate forwarding-only
identity for the existing Infra loopback HTTP gateway (33109); it does not
expand the database key's authority. The Web listener is loopback plus the
connector's exact bridge address/device. No public socket, Docker port
publication, provider API write, DNS change, application restart, database
migration, or runtime/runner image rebuild is performed.

The command tests the gateway's unknown-host denial from Infra, Web
loopback and the existing connector network namespace, then checks denial
from the unrelated generation-worker network namespace. On Web transport
acceptance failure the managed socket and SSH units are disabled/stopped;
the exact configuration and key are retained for the same confirmed command.
The Infra authorization is additive, source-restricted and restricted to
one remote endpoint. SSH daemon configuration is checked before reload and
the previous root-managed configuration is retained. The command refuses
drift, including a changed bridge address or existing trusted host keys;
do not remove unrelated services to bypass a refusal.

`HOSTED_CONNECTOR_ORIGIN` is the actual connector-reachable private URL.
It is not a public website, not evidence of Cloudflare wildcard routing or
TLS, and not evidence of a successful customer publication. Preserve the
original Host header in any later Cloudflare route configuration.

The expanded inventory also reports operation ID, host admission/fence
presence, retained release count and a bounded worker environment flag
summary (no credentials). A missing private-runtime run after successful
database preparation does not establish an absent remote admission; do not
replay DDL or delete the pending publication. Use the existing fenced journal
and the exact provider evidence to select the next recovery action.

The existing three-candidate guard is unchanged. Retained artifact state,
container/relay identity and live admission are coupled in the current
runtime; resource-based admission and idle resume require a coordinated
controller change rather than raising this limit or removing the check.

Listener startup distinguishes missing expected endpoints (bounded readiness
retry) from unexpected or duplicate listeners (immediate failure and managed
unit shutdown). `ORIGIN_WEB_LISTENER_PENDING` reports the two expected
endpoints' presence; `ORIGIN_WEB_LISTENER_EVIDENCE` identifies unsafe scope.
Before cleanup, `ORIGIN_WEB_UNIT_STATE` reports only service state and exit
status metadata. A retry never bypasses exact listener or namespace probes.

### Hosted production dependency handoff

Use `runtime_dependency_export: true` in the existing reviewed `--runtime-policy` JSON for an application-only update. Only the generation worker receives `ZOEBUILD_RUNTIME_DEPENDENCY_EXPORT=1`; this does not authorize an unverified artifact, database mutation or public route. Retain any other intended reviewed policy settings. Missing configuration leaves queued publication work unclaimed.

### Shared edge candidate (not an activation plan)

The existing preview Worker supports opt-in canonical publication and Cloudflare
for SaaS customer-hostname branches using a same-zone DNS override while
retaining the original public Host. Both remain disabled in the candidate.
`PUBLISHED_HTTP_MODE=streaming-v1` and `PUBLISHED_WEBSOCKET_MODE=bounded-v1`
are separately reviewed gates; the bounded HTTP fallback remains available.
Before any wildcard or SaaS fallback route, test exact provider ingress/Host
behavior on an isolated hostname, ownership, TLS, browser isolation, application
authentication, redirects, host-only cookies, upload/stream/WebSocket limits and
rollback to the retained DNS/Worker deployment. Do not switch native previews or
retire Fly until the separate PSL, browser and HMR gates pass.


## Hosted resource admission candidate (source acceptance only)

The existing hosting policy remains valid. If a reviewed `resourceBudget` is
present, the canonical production runtime separates durable project admission
from compute allocation: the legacy `maxCandidates` field is retained for
configuration compatibility but does not impose a project or release count in
resource mode. The schema is strictly bounded, root-owned and optional; absent
a reviewed budget the existing live count policy is unchanged.

The resource budget has six integer keys: `memoryMiB`, `cpuMillis`, `pids`,
`reserveMemoryMiB`, `reserveDiskMiB`, `reserveInodes`. The reserves must be at
least 1024 MiB of memory, 5120 MiB of disk and 1024 inodes. Actual budget values
must come from reviewed host evidence, not a subscription tier or example file.
Each application reserves its actual container limits (512 MiB, 750 millicores,
96 pids); a database relay adds 128 MiB, 500 millicores and 48 pids. Existing
allocated containers are counted until a durable lifecycle transition proves
otherwise. Inactive database-free releases can now transition through
`reclaiming` to `reclaimed`, remove only the exact verified application
container, and later transition through `reactivating` during retained rollback.
Crash replay finishes either transition under the existing capacity lock.
Immutable artifacts, history, addresses and project state remain retained.
Database-backed retained releases keep their app/relay containers because the
runtime credential exists only in that retained Docker configuration; active
applications and customer background jobs are never traffic-idle suspended.

Admission validates exact directory/container correspondence and resource
limits. Preparation holds the existing capacity lock through materialization
and runtime creation, using the verified artifact/dependency byte and entry
counts and both filesystems' free space/inodes. Memory headroom deliberately
counts all existing reservations against MemAvailable again (conservative).
CPU budget is an operator-set reservation bounded by visible CPU affinity,
not a live CPU throughput guarantee or whole-host cgroup enforcement. External
Runner/DB workloads are not controlled by this allocation ledger. There are no
new destructive cleanup actions, database allocations, or credential exports.

Canonical commands:

```
bash zoe-infra/hosts/zoebuild/deploy.sh hosting-resource-self-test
bash zoe-infra/hosts/zoebuild/deploy.sh hosting-resource-preflight
# Optional non-secret reviewed budget input; still read-only:
bash zoe-infra/hosts/zoebuild/deploy.sh hosting-resource-preflight --budget-file /path/to/reviewed-budget.json
```

The preflight uses the canonical strict SSH transport and runs the exact
candidate resource checks under the existing rootless hosting identity. The
installed controller and actual policy remain unchanged. The fence-zero
admission snapshot proves only the supported metadata shape, not a live fence
or authorization to switch. It rejects pending replacement, grant or retained
release state. A separate aggregate reports resource reservations and host
headroom. No output includes Docker environment or database secrets.

`hosting_upgrade.switch_admitted_only` is an internal controller-only switch
primitive sharing the existing immutable installation, original retention,
config replacement and gateway health checks. Its supported scope is an empty
container engine with exact fence-zero admissions and no grant/release state.
It preserves the existing image, revision and admissions, and allows only a
reviewed budget delta. A caller must supply both deployment locks, exact
bundle/config/snapshot pins and an external live publication fence. The
primitive is intentionally NOT connected to a live command or routine update
transaction yet. A future coordinator must bind those inputs, cover rollback
and uncertain dispatch outcomes, and use a release-aware adapter when retained
containers exist (database relays bind the immutable old controller `/code`).
The old initial cutover command remains empty-executor-only; do not use it to
bypass these checks. No live resource mode activation is authorized by this
source package.


### Routine admission-preserving hosting controller and streaming HTTP update

`hosting-resource-self-test`, `cloudflare-edge-self-test` and `deployment-self-test`
are local acceptance commands through the canonical `deploy.sh` entrypoint.
An application-only routine release can optionally include `--hosting-plan FILE`.
The JSON plan binds the deterministic `hosting.tar.gz` SHA-256, the exact
`HOSTING_ADMISSION_ONLY_SNAPSHOT` SHA-256 and a reviewed `resourceBudget` (same
six fields as `hosting-resource-preflight --budget-file FILE`). The same plan
file must be provided to update-stage, update-prepare, update-bind, activation,
status, wait, rollback and related routine operations. Runner image replacement
is deliberately excluded from this controller-only adapter.

The canonical prepare/bind packages carry the immutable controller archive.
The Infra preparation receipt records the exact old controller/source pins,
policy, service and restricted SSH command hashes, candidate policy and the
admission-only snapshot. During routine replacement the existing coordinator
holds the deployment locks, keeps Web/worker/authority callers stopped and
Runner admission closed, and revalidates the entire plan. The original controller
and config are retained. No database, release, or customer container is deleted.
Explicit pre-public rollback restores the exact original config only while the
admission snapshot remains unchanged. Any partially executed switch, unknown
outcome, runtime container, retained release, runtime grant or nonzero fence
blocks the admission-only adapter. Do not use it for a later occupied executor.

The production gateway now accepts bounded HTTP/1.1 fixed-length and chunked
requests and streams validated responses through the existing committed route
and isolated Docker exec transport. Limits are 64 MiB upload, 128 MiB response,
120 seconds overall, 20 seconds IPC/relay inactivity (existing client socket
10 seconds), and four concurrent gateway workers. Response headers, cookies,
origin and route authority remain validated; a revoked or interrupted response
is closed without a clean terminal chunk. Bytes already delivered cannot be
recalled. There is no request replay. Unsupported framing (including ambiguous
length, chunk extensions, trailers and upgrades) is rejected. Unknown-length
oversized requests can have already delivered a prefix to the app; this is not
an atomic upload protocol. Applications requiring atomic uploads should use
application-level validation/transactions or managed multipart storage.

The optional Worker `PUBLISHED_HTTP_MODE=streaming-v1` must not be activated
until the matching gateway, actual Tunnel framing and public canary are verified.
The candidate remains disabled for public publication and retains bounded-v1
mode by default. Preview routing is unchanged. Bounded WebSockets, verified
single custom-hostname grants, and database-free retained-release reactivation
are source-implemented; live Cloudflare routing, provider SaaS activation,
indefinite SSE and suspension of active/background-task applications are not.
Do not retire Fly.io without preview isolation/HMR proof.

### Bounded publication WebSocket candidate

The private production gateway supports plain HTTP/1.1 WebSocket upgrades via
its existing verified-runtime Docker exec relay. No additional service or port.
The original public origin, committed grant, exact runtime and selected
subprotocol must match. The gateway rechecks the route on each I/O event and
at least once per second during idle periods (subject to authority I/O latency).
Cross-origin browser upgrades, other upgrade protocols, non-13 versions,
invalid accept proofs, extension negotiation, duplicate handshake values and
non-host-only/non-Secure response cookies are rejected or stripped. Application
authentication is still the application's responsibility. An upstream denial
returns the status without an upstream body. The gateway relays opaque bytes;
WebSocket frame semantics are owned by the app and client.

Initial transport budgets: 600 seconds absolute duration, 60 seconds idle,
64 MiB each direction, at most two upgraded sessions among four gateway worker
slots, and bounded relay queues. Sessions terminate on grant revocation, timeout,
quota exhaustion, disconnect or relay failure; clients must reconnect. These are
host safety limits, not plan allowances. Compression, indefinite sessions and
high fanout are not implemented. HTTP and existing preview semantics are unchanged.

The Worker candidate has a separate `PUBLISHED_WEBSOCKET_MODE=disabled` default.
`bounded-v1` is opt-in only after installing the matching controller and proving
actual Cloudflare Worker/Tunnel 101 upgrade, subprotocol, cookies, bidirectional
messages and revocation on an isolated published hostname. Local Node fetch
fixtures cannot establish Cloudflare's provider-specific WebSocket semantics.
No DNS, Worker route, Tunnel ingress, app or hosting policy activation is implied.

### Custom domains and Cloudflare for SaaS

The additive `BuildCustomDomain` migration retains the customer hostname and
owner after removal, enforces one active hostname per project and one project
per hostname, and records provider operation/status/validation evidence. The
application performs find-before-create recovery, exact provider-ID reads,
separate read/write credential use, DNS instruction rendering, explicit
reconciliation and removal. Only `providerStatus=active`, `sslStatus=active`, a
successful operation and a current `custom_domain` entitlement enter a route
grant. Missing provider state revokes the grant instead of serving stale traffic.

The route grant carries at most one validated customer hostname. The private
gateway resolves it back to the already committed canonical project host,
preserves the customer HTTPS origin for application auth/CSRF, and rechecks the
same grant before and during streaming/WebSocket transport. Response cookies
must remain Secure and host-only. The Worker accepts an external hostname only
with `CUSTOM_HOSTNAME_MODE=cloudflare-saas-v1`; the default is fail-closed.

Cloudflare plan/payment availability, the fallback origin, `connect.zoebuild.site`,
the Worker route, scoped tokens and a live custom-hostname TLS canary remain
external activation prerequisites. Do not set the mode or application provider
switches before those checks and the migration have completed.

### Reviewed ingress admission enrollment

The existing `release-build --with-signer` receipt identifies the application
and signer images at one source revision. To select the signer in the ordinary
routine application update, add `ingress_signer_image` with that exact immutable
signer reference to the reviewed `--runtime-policy` JSON, preserving the other
intended policy settings. The reference is an image selection, never an app
runtime environment variable. Stage verifies the digest and revision and runs
an isolated closed-gate HTTP rehearsal inside the selected signer image, using
only fixture credentials, loopback networking and a read-only fixture mount.
Prepare, bind and activate retain the same reviewed policy and Compose delta.

The coordinator enrolls the existing signer with `ZOEBUILD_INGRESS_ADMISSION_REQUIRED=1`
and `/var/lib/zoebuild-deploy/ingress-admission` mounted read-only at
`/run/zoebuild-admission`. The host directory and marker are root-owned and have
exact modes 0755 and 0644. The marker contains exactly `closed\n`. Do not create,
edit or remove these files manually; the existing durable coordinator manages
and journals them. Initial enrollment deliberately uses the existing stop-first
Web sequence because the old signer does not implement the gate. Later routine
updates drain admitted signer requests before stopping Web, even when the signer
image is retained. The signer is started closed and admission only reopens after
health, retained-service identity, checkpoint/ledger and peer checks.

The in-flight proof is scoped to the enrolled signer process; a restart, unknown
completion, malformed marker or timeout cannot establish a drain. This does not
replace the existing durable work, direct-path, Runner or database fences. The
ordinary rollback can recover the exact legacy or gated early-stop prefix and
an exact drain-only attempt when the original signer and services are intact.
Unknown histories, public-start intent or migration dispatch remain subject to
the existing refusal/reconciliation rules. Initial enrollment can still incur
editor downtime. Live Docker/Compose parity, isolated candidate image rehearsal,
all ingress paths and actual host recovery must pass the staged/live checks.

Independent hosting grant renewal is not enrolled by this change. Do not launch
the separate hosted-grants entrypoint alongside the ordinary worker until a
reviewed exclusive handoff and read-only database authority are implemented and
validated. This change alone does not guarantee uninterrupted published serving.

For a read-only check before routine preparation, use
`deploy.sh ingress-status <baseline-manifest>`. This uses the canonical host
transport and the same enrolled signer identity, marker and admission probe as
preparation. It reports open/closed, in-flight count, uncertainty and gate
readiness separately. A successful observation is not permission to reopen,
restart, drain or activate anything. An unenrolled signer has no gate proof.
Run `deploy.sh ingress-status-self-test` for local fixtures; no host is contacted.

Explicit `ZOEBUILD_DEPLOY_SUDO=cached` permits the read-only `ingress-status`,
`baseline-status`, `catalog-status` and `v1-release-plan` dispatchers to use
SSH BatchMode without a terminal or password prompt. It requires an already
valid operator sudo timestamp and SSH credentials. A failure is not retried;
no new privilege or maintenance authorization is granted. The normal
interactive authorization flow is unchanged for production mutations.

### Customer commercial closure (source-only candidate)

`deploy.sh credit-price-review --product prod_... --price price_... --amount-cents 500`
uses the pinned Web host, live shared Web Stripe identity and existing read-only
platform inventory. It performs only HTTPS GETs for the specified product and
price, requires active/live/fixed USD one-time terms, and prints safe review
evidence. It never configures a product, charges a card, grants credits,
creates a catalog revision, changes an environment file, or certifies fees,
tax obligations, settlement, or commercial approval. Keep funding disabled.
After the shared Web product ID is configured by the authorized operator,
publish reviewed terms via the existing Admin credit manager with the actual
six independent review references; do not copy credentials to generation.

The optional `release-build --with-web` uses the same workflow and accepted
commit to build the shared Web image including the Admin/API changes. It is
compatible with `--with-signer` but not `--commit-only`. Its receipt includes
`web_image`; it verifies the requested step and immutable image digest on
resume. It does not promote or deploy Web, Runner, signer or application.
Deploy the shared Web candidate separately through its existing authorized
Web tooling after verifying its digest and migration compatibility.

Routine Web activation now refuses retained public selections until a proven
independent grant renewal handoff is implemented. `--hosted-grants-check` is
still projection-only; do not bypass the guard or start an extra renewal loop
with the generation worker. Retained storage admission only covers the accepted
recorded media path. The installed renderer inventory does not certify
rootless JPEG capture, R2 isolation or cleanup. These remain live acceptance
blockers, as does custom-domain provider configuration.

### Independent hosted renewal: ownership protocol source readiness

The hosted controller now supports `renewal-owner-status renewal-service`
through both restricted keys. Grant installation takes a shared lock on
`~zoebuild-publish/.zoebuild-renewal-owner.lock` and checks the root-owned
`/etc/zoebuild-hosting/renewal-owner` marker while holding that lock and the
existing per-project admission lock. An absent marker preserves `worker`; an
invalid marker fails closed. The dedicated key can renew only in `independent`
mode and the general control key can renew only in `worker` mode. A future
operator-owned handoff must acquire the exclusive lock on that same inode,
verify the installed controller and both forced commands, and atomically change
the marker only after proving a warm standby and fresh host grant coverage.
Do not manually create or change that marker.

The opt-in `hosted-renewal` Compose profile uses a separate restricted
DB environment and renewal SSH key, without ordinary worker secrets or ports.
It starts in standby when the host reports `worker`; the existing supervisor
starts only after the host reports `independent`. The worker can participate in
the same lifecycle when the future enrollment sets
`ZOEBUILD_HOSTED_RENEWAL_COORDINATED=1`; default worker behavior is unchanged.
The read-only `--hosted-grants-check` still performs no SSH or grant writes.
The service's heartbeat distinguishes standby from active completed cycles;
it does not prove exact cross-host inventory coverage.

This is not production enrollment. Do not start the profile, modify live
Compose, install the controller, enroll keys, change ownership, or bypass
`ROUTINE_INDEPENDENT_RENEWAL_NOT_ENROLLED` on the strength of source tests.
The canonical deployment still needs reviewed DB/SSH credential enrollment,
controller installation, verified cross-host coverage, transfer/rollback
transactions and retained-service verification across normal updates.

### Renewal credential preparation (pre-migration, canonical routes only)

The route projection uses a fixed, parameterized SQL projection when custom
hostnames are disabled: no future custom-domain columns or unrelated table
privileges are required. The enabled path requires the applied pair migration;
it never falls back on SQL errors. The exact role ACL checker and credential
preparer derive the same reduced column set. The route supervisor reports a
stable SHA-256 of actually acknowledged deployment identities. The `coverage`
probe requires exact expected count, digest, zero database scopes, and fresh
acknowledgements; ordinary service liveness is not maintenance authorization.

`deploy.sh hosted-renewal-credentials MANIFEST --release-sha REVISION --app-image
DIGEST --baseline-revision LIVE_REVISION --retained-count COUNT
--retained-coverage-sha SHA` prepares the dedicated Web-host role, root-only
application environment and node-owned key without starting a service or
changing the owner. The candidate must already be staged, match its reviewed
source and provide an actual restricted-role, read-only projection of the
reviewed retained routes. The preparer does not rotate an existing secret or
use a general application credential. It checks the existing deployment lock
and live worker identity. A failed or unknown result requires inspection and
reconciliation using the same stored credential; it is not permission to
switch the owner. The command emits only a public key and redacted status.
The canonical production preparer stores the new credentials under
`/var/lib/zoebuild-deploy/hosted-renewal`, not the operator-writable `/opt`
tree. The coordinator binds the same two paths when extracting the existing
Compose service. The strict root-owned ancestor and file guards remain in
force; existing legacy credentials require explicit review rather than
implicit rotation or relocation. The resulting runtime policy is compact JSON
within the existing 4096-byte admission limit. The changed profile requires
fresh staging/preparation/binding receipts, but no application image rebuild.

The retained coverage digest uses UTF-8 compact JSON, one positional array per
project sorted by project ID: `[projectId, operationId, deploymentId, fence,
sourceVersion, artifactHash, objectSha256, activatedAt, hostname, databaseRequired]`.
The existing retained-host adapter supports only non-database-backed retained
applications. Compare independent live Web and Infra evidence before any
future handoff; an operator-supplied digest or a healthy standby alone does
not establish that the active customer runtime remains served.

This is still credential preparation, not a production ownership transaction.
The occupied-controller installation, key enrollment on Infra, continuous
handoff/rollback, post-migration domain-role expansion and safe gateway
replacement must be integrated before enabling custom domains or removing the
existing routine activation guard. The current role uses only the explicitly
disabled domain projection, and must not be treated as the final enabled-mode
credential. No manual owner marker changes or unreviewed privilege expansions.

### V1 custom-domain protected enrollment

Reuse `update-media-provision` with `--media-secret-kind custom-domain`. The
private local mode-0600 JSON contains exactly `zoneId` and `apiToken`. Use
one dedicated zone-scoped SSL and Certificates Edit credential; do not grant
account-wide permissions. The existing canonical Cloudflare SaaS adapter
reviews that token's inventory access in
the pinned zone and the active `connect.zoebuild.site` fallback before SCP.
The private JSON is installed with the same no-rotation, deployment-lock,
protected-parent and atomic no-overwrite rules as R2 credentials. No secret
values are passed in argv or emitted in reports. This is read-only provider
evidence; it does not establish mutation privileges, Worker routing or TLS.

```bash
deploy.sh update-media-provision "$BASELINE_MANIFEST" \
  --media-secret-kind custom-domain --media-secret-file "$PRIVATE_FILE"
```

After the reviewed Cloudflare routing and live canary prerequisites have
been checked, a reviewed application runtime policy may include
`"custom_domains": true`. The canonical update adds a read-only bind to
editor Web only, sets the provider review/target there, and sets the non-secret
route projection flag in the generation worker. The independent renewal
service must receive the same flag separately through its eventual reviewed
enrollment. No Cloudflare token is passed to the worker, private authority,
Runner or independent renewal. The production provider reads the protected
file; a nonempty environment credential (including the single-token env
name or the old pair) is rejected, not silently preferred. Read-only provider
instances cannot create or delete hostnames even though the token is shared. Existing live Compose drift is still refused.

Inventory reports `custom_domain_protected_mount` separately from legacy
environment fields. Mount presence does not prove the provider can create or
remove a hostname. Do not enable the policy until the remaining renewal and
canonical activation prerequisites are complete. Finish with an entitled
owned test domain, real DNS ownership, TLS, route/redirect, and removal tests.

### Reviewed V1 release plan and live preflight

Use `deploy.sh v1-release-plan` before the consolidated application build or
staging, with the actual running ZoeBuild application revision and the exact
clean candidate commit. The adapter reviews only the pinned Dec 14–16 V1
migration tail; the existing stage/prepare coordinator still verifies Git,
image SQL bytes, the live ledger, migration authority and isolated backup
rehearsal independently. No migration SQL, grant writes or service changes
are performed by this command. The plan file is created exclusively, not
replaced, and is not an approval receipt.

```bash
deploy.sh v1-release-plan "$BASELINE_MANIFEST" \
  --baseline-revision "$RUNNING_APP_REVISION" \
  --release-sha "$RELEASE_SHA" --output "$PLAN_FILE"
```

For read-only evidence against the committed HEAD while implementation is
in progress, use `--status-only` instead of `--output`. The two options are
mutually exclusive. This mode does not create a migration plan, accept the
working tree, or authorize activation. It compares the live ledger with the
committed migration inventory; a dirty checkout is permitted only for this
status mode.

It prints exact workload counts without customer identifiers, the applied
migration count and the pending SQL name/checksum list. A database ahead of
its running application image is a distinct blocked condition; do not edit the
plan or try a direct Prisma deploy to make that check pass. The schema-3 plan
extends the existing typed schema-2 gate with reviewed NOT NULL boolean
columns and literal default values, and existing tables needing DDL ownership
for index or constraint changes. Both migration paths verify pre-existing row
fingerprints and the new boolean schema/default/backfill independently.
Existing schema-1 and schema-2 plans retain their contract. Newly created
tables are pinned by their migration bytes and must be empty after rehearsal.

Controller-only upgrade planning and replay share one strict forced-command
rewriter for the existing `--ssh` key and optional `--ssh-renewal` key. It
preserves comments and key material, rejects unrecognized options, duplicate
roles/keys and extra commands, and changes only the immutable controller path.
It does not enroll keys or change the renewal owner. The current routine
retained-publication activation prohibition remains authoritative.

A successful preflight and image build permits staging only. Live independent
renewal enrollment/handoff, Shared Web replacement, real provider acceptance
and reviewed commercial activation remain separate gates. No command here
can authorize them or bypass retained publications.

### Occupied controller transition (source-only, before renewal ownership)

`deploy.sh hosted-renewal-compatibility PREDECESSOR.zip --output REVIEW.json`
executes the reviewed historical gateway, route parser, SSH controller and
HTTP handler against the candidate closure. It exercises real fenced state,
route file writes, and the historical HTTP listener with a mocked container
relay. The four exported historical files must match the live controller pins;
the other ten files are taken from the candidate only when the full reviewed
closure matches the live Infra receipt. The output is a local compatibility
review, not a host authorization. Historical code is test input only, never a
second deployed implementation.

`renewal_control_transition.py` supplies a private coordinator subtransaction:
verify an occupied retained snapshot; stage a content-addressed controller;
retain original forced-key bytes; select the exact general key and dedicated
renewal key; prove that the old worker key reaches the new status RPC; revoke
publisher read access to the old controller entrypoint (root-only mode 0600,
unchanged bytes); drain already-running predecessor interpreters; observe
fresh canonical grants through the old gateway's actual parser; and compare
the complete retained runtime, gateway process, policy and unit inventory.
The sole reviewed configuration hash change is the authorized-keys file.
The original owner remains `worker`. The old gateway is not restarted.
The helper retains a write-ahead journal and a separate explicitly fenced
rollback that restores the original key bytes and predecessor mode. Failed
or unknown writes require reconciliation; a partially applied transition is
not a handoff receipt. The helper has no production CLI entry point and is
not yet dispatched by the durable two-host coordinator.

The actual historical controller can still write a grant even when the new
owner marker selects `independent` if its old entrypoint is reachable. The
actual historical gateway rejects paired-domain grant shapes, including the
new redirect field, even for canonical routes. Therefore no ownership switch
may precede predecessor revocation and drainage, and no paired-domain grants
may be issued before the new gateway is safely serving. Do not manually
chmod old code, edit authorized keys, start the service, change the owner, or
remove the existing activation guard. Local tests do not prove network/lease
continuity on the production hosts.

### Occupied renewal owner proof (private coordinator primitives)

`renewal_owner_transition.py` uses the existing publisher-owned
`.zoebuild-renewal-owner.lock` inode with a bounded exclusive lock. It accepts
only the completed occupied-control enrollment journal, retained gateway and
container identities, and a pinned Web standby proof. It journals the exact
original marker (including absence), observes fresh canonical grants, and
changes the protected marker atomically without stopping the worker or gateway.
The candidate Web proof must acknowledge the exact retained coverage digest
from the same standby container, and Infra must independently observe fresh
grants issued after selection. A failure is not activation authorization.
Explicit restoration of the original owner requires the same live worker and
publication fence, followed by fresh canonical grant evidence. No automatic
retry or rollback of an uncertain mutation. The short lease budget is an
admission check, not a guarantee that a failing network cannot interrupt
serving.

`renewal_web_proof.py` checks the pinned renewal Compose service, exact
credential environment and private mounts, network, sandbox, entrypoint and
container identity. It invokes the existing renewal health/coverage commands
without disclosing credentials. Standby health is not active grant coverage.
The reviewed private modules are included in the canonical prepare/bind
package's exact inventory; they are not exposed as arbitrary remote commands.
The existing routine activation guard remains closed. The durable two-host
coordinator must still implement profile startup, scoped peer sequencing,
publication fencing, owner compensation, gateway cutover and migration-aware
renewal privileges before these primitives may be dispatched in production.

### Coordinated Shared Web candidate (V1)

The optional `runtime_policy.shared_web` object requires three fields:
`image` (immutable `ghcr.io/jhector1/zoeskoul-web@sha256:...`),
`catalog_revision` (the reviewed live subscription catalog revision from the
baseline manifest), and `credit_product_id` (the reviewed Stripe product ID).
It requires the application candidate and ingress signer in the same policy.
Stage and prepare pin the existing Web Compose topology, resolved configuration,
image identities and candidate schema/migration parity with the Builder image.
Only the candidate image is pulled at stage. By default the candidate overlay
sets credit funding to `off`; previously enabled funding is rejected rather
than silently disabled. The overlay preserves unrelated environment and Compose
settings and mounts the sanitized maintenance projection read-only.

For explicitly reviewed live credit top-ups, the same object may additionally
contain `credit_funding: {"mode":"live","topup_revision_id":"<actual UUIDv4>"}`.
This is the existing Admin-published `builder_credit_topup` policy revision ID,
not the subscription catalog digest or a Stripe price ID. Never fabricate this
ID or the six required independent review references. The Admin publication
workflow remains authoritative for economics and immutable policy validation;
its operator must review actual merchant fees, payment methods/taxes,
refund/dispute handling, metering/recovery, and audit/incident readiness.
Stage, preparation/binding and replacement recheck the exact active head and
read the configured live Stripe product and each price through the existing
GET-only price verifier. Drift, missing policy, missing evidence references or
provider mismatch blocks progression. This does not create a Stripe object,
publish an Admin policy, initiate checkout, grant credits, or verify the content
of the review references. The existing runtime checkout still validates policy
and provider price and the historical ledger remains unchanged.

The automated release wrapper also accepts an explicit
`release --new --credit-funding-revision <UUIDv4> --keep-auth-during-build`
selection on a new coordinated release. Use the exact same revision on
`release --activate --credit-funding-revision <UUIDv4>
--confirm-live-credit-funding --accept-no-auto-rollback`. The immutable
automation plan pins this selection and existing stage/prepare/replacement
checks verify the live catalog. For interrupted preparation reuse
`release --resume --credit-funding-revision <UUIDv4>`; for an already
submitted activation use `release --resume` without selection or
confirmation. No existing deployed receipt is repurposed. Later coordinated
releases preserve live funding and must explicitly confirm activation.

Only the explicitly authorized canonical `update-activate` invocation selecting
live credit funding accepts `--confirm-live-credit-funding`, in addition to
existing maintenance/migration confirmations. Stage and prepare do not authorize
funding. This switch is not a substitute for commercial approval or successful
release acceptance. Replacement revalidates the reviewed head immediately before
starting the candidate. Subsequent legitimate Admin catalog changes remain
possible without redeployment; the deployment pin is a release acceptance
snapshot, not a second runtime catalog. No change to the ingress or retained
publication safety requirements is implied.

The existing durable Web routine replaces the selected Shared Web service after
migration and candidate dependency checks, before ingress reopening. It records
stop intent, requires a confirmed graceful stop, checks the candidate process,
configuration, checkout parity and restart policy, and rechecks its identity
at final acceptance. Redis, scheduler, PostgreSQL and other unrelated containers
are not replaced by this step. A brief Shared Web service interruption is
possible. Uncertain stop/start outcomes block further activation; there is no
automatic rollback of an uncertain Shared Web replacement. The original image
and durable evidence are retained. The independent-renewal guard is unchanged:
this option does not authorize activation with retained publications until the
renewal handoff is integrated and proven. Local fixtures mock host operations;
actual deployment topology and live checkout still require host acceptance.

### Occupied canonical-route renewal orchestration

The existing detached Web routine can now select a reviewed
`runtime_policy.hosted_renewal` object, bound to the exact candidate hosting
archive, extracted canonical renewal Compose service, and predecessor/candidate
compatibility closure. Generate the object locally with the canonical
`hosted-renewal-policy` command (`--policy`, `--compatibility`, `--bundle`,
`--output`). It requires an explicitly disabled `custom_domains` setting and
the reviewed ingress signer. This is not a complete V1 activation policy.
Preparation and binding pin the bundle and Compose profile on both hosts.

The Web routine fences editor and Runner admission while retaining the live
original worker. It uses the existing release-bound forced SSH peer as a
bounded duplex transport, accepting only five fixed callbacks. Infra installs
the reviewed control-only candidate, replaces the scoped key set, confirms
original-worker protocol compatibility, and revokes the predecessor entrypoint.
Web starts the pinned restricted standby using the already prepared credentials
and canonical profile, never adopting an unrecognized service. Only the exact
independent owner and acknowledged retained route coverage allow the original
worker to stop. The original customer containers and gateway remain retained.
A known failed owner acknowledgement may attempt explicit restoration under the
same verified fence and worker identity. Unknown/disconnected outcomes block
activation and require journal reconciliation; no automatic replay or generic
rollback after handoff intent is permitted. The new worker is configured to
respect the coordinated owner protocol.

The original gateway has a single listener and rejects paired-domain route
grants. The occupied gateway transition below now covers listener replacement
for canonical routes. Post-migration ACL expansion and full custom-domain
enablement are not authorized by this policy.
Do not execute this partial policy as the final V1 production release. The
transport tests use real local sockets and the sequencing tests mock the two
hosts. They prove neither the production Compose topology nor uninterrupted
lease coverage across the real inter-host connection.

### Retained renewal coverage after worker shutdown

The initial handoff captures the original worker's reviewed nonsecret
configuration before it stops. The same independent container, image,
restart policy, restricted environment, protected credential files, mounts
and exact fresh route acknowledgements are then checked without consulting
the original worker. The durable Web routine rechecks before migration,
Infra replacement and reopening, Shared Web replacement and public ingress
reopening. A failed bounded proof stops further deployment progression; it
does not stop the renewal service, restore the old owner or authorize an
unknown-outcome rollback. This also protects later canonical-route upgrades
with an existing enrolled independent owner. Gateway/custom-domain cutover
remains a separate implementation requirement.


### Retain an already enrolled canonical renewal service

For a later occupied canonical-route application update, reuse the same
reviewed `hosted_renewal` policy. Preparation captures the prior independent
container identity, immutable application image and revision, and public-key
fingerprint. The prior generation worker must have the coordinated owner flag.
The Infra preparation checks the independently selected owner marker, exact
predecessor and candidate controller source pins, both restricted forced
commands, predecessor entrypoint revocation, and fresh canonical grants.
The exact retained hosting snapshot includes the authorized-key file hash.
Cross-host binding and the duplex handoff request must agree whether this is
initial enrollment or retention of an existing owner.

For retention, the coordinator performs only read-only controller and grant
checks and exact Web acknowledgement; it does not reinstall keys, restart the
renewal service, move ownership, or select the new application image for the
retained renewal container. The live proof after worker shutdown continues to
use the previously pinned renewal image, service and key. Drift or lost
coverage blocks further progression. The existing restricted service is
retained through the application, migration and Shared Web steps.

This mode is limited to the reviewed occupied canonical-route controller
closure (one through sixteen active routes, no retained database lease, no
paired domains), and it does not upgrade the renewal service itself. Empty
retained-owner inventories, changed controller/ACL contracts and domain
activation still need a reviewed transition. The reviewed occupied gateway
transition below covers the exact predecessor-to-candidate listener change. The local
fixtures exercise the mode binding, forced-key parser, retained-image proof and
non-replay path; they do not constitute live host acceptance.


### Occupied gateway transition on the existing private endpoint

The `hosted_renewal` routine now prepares an explicit gateway transition when
Infra serves the reviewed predecessor. This uses the existing loopback port
33109, SSH origin forwarding and Web socket bridge; it creates no firewall
rule, public listener, DNS change or persistent second ingress service.
The committed gateway subclass opts into Linux TCP `SO_REUSEPORT`.
The read-only Infra preparation/bind checks require Linux x86_64, an exact
single gateway process and listener, working `pidfd_getfd` under the actual
operator authority, no systemd drop-ins, and a real ephemeral two-transfer
reuse-port selector fixture. The listener duplicate is closed without changing
live socket options during preparation. Failure blocks the release.

After independent renewal is acknowledged, the old worker is stopped and the
platform migration is complete, the existing durable Infra `replace` phase
installs a temporary systemd service with the exact candidate controller and
unchanged account, environment and private endpoint. The operator changes the
original listener's reuse-port option and installs a constant classic BPF
selector. New connections are directed to the temporary gateway; existing
accepted TCP connections remain owned by the original process. The selected
process is proven through the real loopback socket and an unallocated-host
404 check. The original may stop only after its accept queue, owned TCP
connections and pending handshakes have drained for three samples. The
canonical unit is then updated and started, the same selector transfer and
drain are performed, and the temporary service and unit are removed. The
existing Runner fence, original publication inventory, independent grants,
controller closure, key scope and runtime policy are checked; customer
containers are neither restarted nor replaced. The final gateway process and
unit identity are journalled and verified before Runner admission opens.

Each drain has a bounded 660-second budget; the Infra replacement monitor has
an expanded budget for both drains. No explicit forced termination of live
customer connections is used. An unknown outcome or drain timeout halts the
routine; the journal and any temporary unit remain for reconciliation. The
routine does not automatically replay the switch, reverse a completed
migration, or clean up an uncertain listener topology. A successful local
socket test or unallocated-host probe is not an end-to-end public availability
measurement. Production must verify the kernel capability, active grants,
real SSH/edge serving and customer HTTP/WebSocket continuity.

The existing canonical-only `custom_domains=false` restriction remains.
Paired custom-domain grants, migration-aware privilege expansion, updating
the renewal service itself and generalizing beyond the reviewed retained route
scope remain separate gates. Rebuild the reviewed controller archive and
compatibility report for the final release; do not reuse a stale closure pin.
Linux-specific kernel tests are skipped on other platforms; transaction and
scope tests use mocked host operations and run without production access.

### Paired-domain preservation contract

Retained coverage now binds the exact custom hostname set and redirect target
in both the application acknowledgment and the gateway read proof. The
canonical-only digest remains unchanged. A mismatched pair or revoked grant
cannot satisfy retained coverage. The privilege preparation helper validates
an exact two-table, column-only expansion of the existing renewal role and
constructs a transaction guarded by database identity, migration, empty active
custom-domain inventory and before/after effective ACL checks.

The routine coordinator now supports an explicitly selected retained paired
transition. Initial enrollment remains canonical-only. The existing
`hosted-renewal-policy --paired-retained` option requires the exact previously
enrolled policy, compatibility report, archive and compose profile. It adds
`hosted_renewal.paired_domains: true` and selects `custom_domains: true`;
`update-activate` requires `--confirm-custom-domains` for this policy. Staging
and policy generation do not authorize provider or database mutations.

For the first paired transition, both hosts must prove the retained corrected
gateway, independent renewal identity, canonical-only route inventory, public
fence, and exact predecessor and candidate column contracts. Under the existing
owner lock, transfer to the retained worker, prove a post-switch grant, and
wait for the independent service to drain to standby. Stop only that exact
service; journal the ACL intent; dispatch the exact guarded two-table SQL;
atomically bind the same restricted credential to paired mode; verify candidate
login, effective privileges and route projection; then start the same Compose
service in standby. Transfer ownership back and prove exact new service
identity and fresh grants before the worker can stop. A failed owner switch
attempts a bounded marker-only compensation when both authorities still exist.
It never treats an unconfirmed acknowledgement as successful. A failed or
unknown ACL dispatch or service stop is not replayed; ordinary rollback after
ACL intent is denied. Forward recovery for such interrupted paired transitions
still requires a separately reviewed journal-specific procedure.

The existing ingress drain gate and database-backed retained-runtime lease
restriction are unchanged. The generated ACL transaction requires live or
disposable PostgreSQL 17 acceptance; the guarded disposable PostgreSQL test
also exercises the exact column expansion and effective-role verification on
17 or later. Provider write permission and an actual custom-domain lifecycle
canary remain independent acceptance requirements. The historical controller
bundle is unchanged. Do not use the paired policy to bypass these requirements.

### Reviewed retirement of a historically uncertain ingress transport

An enrolled legacy signer with `open`, `inFlight: 0`, `uncertain: true` is not
normally drained. The legacy process has no durable per-request identity. A
retirement must never imply that the historical upstream outcome succeeded,
failed or was reconciled automatically. Do not restart it to reset the latch.

The exceptional `ingress-retire` operation replaces only the signer, under the
existing deployment lock. It does not stop the application, generation worker,
renewal service or Runner, dispatch a migration, replay a request, or select
custom domains or live funding. New admissions are closed, exact old identity
and three zero-in-flight samples are required, and the historical uncertainty
is journaled before the proxy is stopped. The candidate must start closed,
pass the normal admission and service checks, and retain all other container
identities before reopening. There may be a short public ingress interruption.
The old outcome remains `unknown` permanently in the root-owned journal under
`/var/lib/zoebuild-deploy/ingress-retirement/<old-container-id>/journal.json`.

Build the accepted release with `release-build --with-signer --with-web` first.
Stage using `update-stage` with the exact app digest and a separate runtime
policy containing **only** `ingress_signer_image`, and include the reviewed
migration plan if the candidate schema differs. Use the same arguments for
retirement with the resulting exact Web stage receipt:

```bash
deploy.sh ingress-retire "$BASELINE_MANIFEST" \
  --release-sha "$RELEASE_SHA" --app-image "$APP_IMAGE" \
  --runtime-policy "$SIGNER_ONLY_POLICY" --migration-plan "$MIGRATION_PLAN" \
  --web-stage-sha "$WEB_STAGE_SHA" --review-file "$REVIEW_FILE" \
  --confirm-historical-transport-retirement --accept-no-auto-rollback
```

For routine operator use, choose `--auto-review --baseline-revision "$RUNNING_APP_REVISION"`
instead of `--review-file`. This collects the canonical live baseline and migration
inventory, workload and ingress transport observations, and a bounded read-only
platform ledger snapshot (checkout attempts, scoped subscription webhook receipts,
paid periods, upload journals, provider request receipts and held reservations).
It generates the incident identifier, uses the local operator identity (or
`--reviewer`), saves hash-bound evidence under
`~/.local/state/zoebuild-deploy/ingress-reviews/`, and requests one terminal
confirmation. `--auto-review --review-only` with neither confirmation flag
collects evidence without changing production. Missing tables, unavailable
transport evidence, ledger mismatch, active work, unmatched checkout attempts,
unprocessed known builder subscription webhooks, incomplete upload intents or
held reservations block automatic review. The host repeats the database snapshot
under the deployment lock and requires exact parity before closing admission.
The approved evidence is retained in the retirement journal. If retirement fails,
read-only ingress status is collected without retrying the mutation.

The automated review is of **local records and transport only**: it makes no
Stripe, R2 or AI-provider API calls, does not establish external transaction
outcomes, and cannot match an unidentified legacy request to a specific operation.
The historical outcome is still `unknown`; the operator must explicitly decide
that transport-only retirement is safe with that limitation. No retry or
reconciliation of payments, uploads or provider operations is performed.

The review document has exact keys `schema` (1), `container_id`, `image_id`,
`restart_count`, `incident_reference`, `reviewed_by`, `historical_outcome`
(`unknown`), `disposition` (`retire-transport-only-preserve-unknown-no-replay`),
and `authority_evidence` (an object with `upstream`, `generation`, `payments`,
`uploads`, `database`, `provider`, `publication` reference strings). The
reviewer must review real evidence and record the unresolved scope and the
safe transport-only disposition. The CLI validates shape and current identity,
not the authenticity or sufficiency of external review references. Never
invent references or assert historical success. An unavailable review blocks
retirement. This operation is synchronous; interruption or uncertain execution
requires review of the root-owned journal, not repetition or deletion. No
automatic rollback or partial-retirement continuation is authorized. Normal
preparation and activation refuse incomplete retirement journals. A successful
retirement allows a fresh normal ingress preparation check; it does not prove
all upstream operations have completed or waive other deployment fences. Stage
again with the complete reviewed runtime policy for the full application update.


### Unresolved Fly preview workloads

`deploy.sh fly-preview-status` samples the exact platform database read-only,
then observes existing app/machine/IP state with GET requests from the existing
generation worker. It prints bounded journal phases, lease/scheduling state,
configuration parity, coarse provider binding and worker error marker counts.
No raw provider responses, credentials, or secret references are printed.
A 404 is **unverified absence**, not retirement evidence. The existing Fly
supervisor remains solely responsible for checkpointing and completing the
provisioning or retirement operation. Do not change resource status to pass
an ingress or deployment gate. `deploy.sh fly-preview-self-test` checks local
dispatch and redaction without production access.

The older operator-only named Machine create helper is intentionally not
installed. It did not acquire the supervisor's operation lease; checking an
expired lease before a direct provider POST cannot fence a concurrent
supervisor claim. Keep provider writes and recovery in the existing durable
supervisor. The maintenance retention and observation-wait proofs remain
unchanged. The historical helper is preserved in the Fly checkpoint commit,
not exposed as a deployment command.


### Ingress request counter diagnostics

The read-only ingress-status command also prints INGRESS_REQUEST_COUNTERS for
a signer providing the process-local admission diagnostics endpoint. The
operator probe verifies the exact running container identity before and after
reading the strictly bounded counter schema. Legacy signers and unavailable or
invalid results are reported as UNAVAILABLE, never as zero. The existing
INGRESS_ADMISSION_STATUS and INGRESS_TRANSPORT_DIAGNOSTICS formats and their
retirement/preparation predicates are unchanged. Counters are neither durable
operation receipts nor authority to clear uncertainty.

### Independent deployment boundary (not yet enabled)

Runner-only staging already exists, but routine activation still coordinates a
Web ingress drain and stops dispatchers before Runner fencing. Removing that
sequence requires proving a separate dispatcher/Runner admission contract:
no lost or duplicated generation, migration, upload, payment or publication
operation; all active grant renewal independent across the replacement; exact
candidate/old Runner compatibility and rollback contracts; and preservation of
preview sessions or an explicit bounded maintenance policy. Until those tests
and live proofs exist, do not bypass the current coordinated fences.


### Verified maintenance percentage in the ingress wall

The routine coordinator already publishes completed-event milestones in the
root-owned public-maintenance/status.json projection (0 through 100).
Opt in when staging a new signer by adding `"ingress_maintenance_progress": true`
to the reviewed runtime policy with `ingress_signer_image`. The only additional
mount is the existing sanitized public projection, read-only at
/run/zoebuild-maintenance. Existing policies and historical receipts retain
their prior overlay shape. The host directory must already exist and pass
ownership/mode validation; staging does not create it. The isolated candidate
image probe verifies the real 45% fixture before any activation. Signer-only
reviewed historical retirement may carry this optional display mount, but it
cannot authorize app, Runner, provider, credit or migration changes.

The wall renders the latest verified numeric milestone only when the status
belongs to the current closed interval; malformed, stale, unavailable or
contradictory status renders an honest unknown-progress message. This is
milestone completion, not elapsed time or a predicted finish time. The status
projection reaches 100 only at the coordinator's technical-health-passed
terminal success. HTTP document refresh resumes navigation when admission
opens; the last displayed wall value may be below 100 because the wall is no
longer served after reopening. All admission, rollback, health and retirement
conditions remain unchanged. API and mutation responses remain plain 503.

### Exact preview transport canary (no customer traffic)

The preview transport canary is a deliberate intermediate step. It enables
only a synthetic project-shaped hostname and the nonce-based transport proof;
all application URLs are denied. The signer returns a host-bound HMAC only
after authenticating the fixed Tunnel origin credential and canonical project
host. It never calls Next, the Runner or the database on this endpoint.

Generate the route-free candidate (the default name is not a release pin):

```bash
bash zoe-infra/hosts/zoebuild/deploy.sh cloudflare-preview-canary config \
  --domain preview.zoebuild.site
```

The output is configuration evidence, not deployment authorization. Do not
attach a wildcard route. The exact candidate needs a verified TLS hostname,
a distinct protected edge secret, an enrolled private connector-to-signer
route preserving the fixed origin Host, and an immutable tested signer image.
All three signer environment variables must be absent or set together; empty
defaults are treated as disabled. Existing Fly preview remains untouched.
Only after a separately reviewed exact canary route is enrolled, run:

```bash
bash zoe-infra/hosts/zoebuild/deploy.sh cloudflare-preview-canary check \
  --domain preview.zoebuild.site
```

The check verifies HTTPS, unauthenticated direct-origin denial, the exact
public hostname's fresh HMAC proof and no-store response, and denial of
ordinary application requests. It does not certify public suffix isolation,
authenticated browser navigation, HMR, or release readiness. A successful
canary must never be treated as authorization to enable customer traffic.

### Cloudflare Pages preview proxy (bounded V1 candidate)

For the approved Pages pilot, use `pages.dev` as the transport domain, not
the shared publishing domain. Generate an exact synthetic Pages project:

```bash
D="$HOME/Downloads/zoebuild-pages-canary"
bash zoe-infra/hosts/zoebuild/deploy.sh cloudflare-pages-preview package --output "$D"
```

The package has one Worker entrypoint, no customer source, no secrets, and a
single all-path Functions route. The function authenticates only its exact
hostname, rejects branch/hashed aliases and uses the existing bounded HTTP
proxy. The canary rejects every path except the nonce proof. For Pages only,
the signer derives each project credential with HMAC from the master and
canonical hostname. A Pages project never receives the master and its
credential cannot authorize a sibling host. To check the transport, configure
the signer with domain `pages.dev`, fixed origin and distinct master secret,
then use the exact generated Pages project with a host-derived
`PREVIEW_EDGE_SECRET` secret binding. The operator credential command prompts
for the master without echo and only writes the derived key into a pipe.
Do not use it until a reviewed signer image and the private exact Tunnel origin
are enrolled. A Pages deployment must be verified at its expected exact
hostname, not a provider-selected suffix or a branch alias.

```bash
bash zoe-infra/hosts/zoebuild/deploy.sh cloudflare-preview-canary check --domain pages.dev
```

The package command also supports explicit application-mode packaging for
an exact actual project ID; do not deploy those packages yet. This is a
transport implementation and pilot packaging step, not the automatic Pages
provider. Durable owner-authorized provisioning, resource admission/retirement,
provider inventory, live grant/hydration and HMR acceptance, and application
environment cutover are still required. Do not alter the published site Worker,
disable Fly, or change any browser origin configuration before these gates.


### Exact Pages preview origin enrollment (no provider cutover)

Run from the real Git checkout using the canonical entrypoint:

```bash
D=zoe-infra/hosts/zoebuild/deploy.sh
bash "$D" cloudflare-preview-origin status
bash "$D" cloudflare-preview-origin provider-plan
```

The inventory returns the exact current tunnel/config/DNS fingerprint, a
review-plan SHA, and the deployed signer configuration state. A read token
requires account Tunnel Read, zone Read and zone DNS Read. No writes occur.

Before enrollment, stage a distinct random 64-hex-character master in a
canonical JSON object with exactly one field, `secret`, using the existing
private credential provisioning command:

```bash
bash "$D" update-media-provision "$BASELINE_MANIFEST" \
  --media-secret-kind cloudflare-preview --media-secret-file "$PRIVATE_FILE"
```

The source file must have mode 0600 and exactly the compact JSON bytes (no
trailing newline); retain the original in protected operator storage for the
canary. This operation stores the immutable file under the existing protected
media-secret directory; it does not configure or restart the signer or contact
Cloudflare. A different key cannot replace the staged key implicitly.

The next consolidated release must build the signer with `release-build
--with-signer` and add `"cloudflare_preview_signer": true` along with the exact
new `ingress_signer_image` digest to the existing reviewed runtime policy.
Preserve all other approved policy settings. The normal stage/prepare/bind
and activate transaction mounts the credential read-only at
`/run/zoebuild-cloudflare-preview.json` only in the existing signer. It runs a
network-isolated candidate image proof with fake credentials, requiring an
unsigned denial and the exact signed Pages nonce result while the admission
gate is closed. Do not modify the running container or reviewed Compose files
outside that transaction. Any future signer replacement must explicitly
retain and rehearse this Pages signer policy; a retained signer is not
replaced. No master secret is embedded in the runtime-policy JSON,
Compose environment, image, or release receipts.

When the configured signer has been deployed, use its reviewed immutable image
reference and install the bridge-only relay:

```bash
bash "$D" cloudflare-preview-origin install --signer-image "$SIGNER_IMAGE" --confirm
bash "$D" cloudflare-preview-origin verify --signer-image "$SIGNER_IMAGE"
bash "$D" cloudflare-preview-origin provider-plan
```

Use the new `PREVIEW_ORIGIN_PLAN_SHA256` and explicitly authorize the exact
route/DNS enrollment, with a separate restricted Tunnel Write and DNS Write token:

```bash
bash "$D" cloudflare-preview-origin provider-apply --signer-image "$SIGNER_IMAGE" \
  --plan-sha "$REVIEWED_PLAN_SHA" --confirm
```

The apply re-reads inventory before and after live host verification, requires
the image and the signed nonce proof from the selected signer, preserves the
existing publication listener and publication ingress rule, and adds only
the exact preview route and proxied CNAME. Never run concurrent Cloudflare
tunnel configuration changes: Cloudflare configuration PUT replaces the full
object and is not a compare-and-swap. A lost or ambiguous response is not
retried; run a fresh read-only plan and explicitly review the observed state.
No wildcard, Pages project, customer route, production release, Fly retirement,
or preview cutover is authorized by this operation. Live Pages canary, browser
authentication/isolation and HMR tests are still mandatory.


### Pages preview provider core (not activated)

V1 uses an exact project hostname on `pages.dev`. The editor, Runner,
saved source authority, native application sessions, and published customer
sites retain their existing roles. A later dedicated `zoebuild.dev` preview
domain is a provider-boundary migration, subject to PSL and live browser
isolation acceptance; it is not a customer-source migration.

The provider core in `reactPreviewPagesProvisionCore.ts` reuses the canonical
Pages proxy source. Regenerate its checked-in template after reviewed proxy
changes with `deploy.sh cloudflare-pages-preview sync-runtime-template`.
Run the local, no-network regression (Node 24 or newer):

```bash
bash zoe-infra/hosts/zoebuild/deploy.sh cloudflare-pages-provision-self-test
```

The application wiring reserves preview resources under authenticated ownership,
then uses the existing BuildResource journal and worker CAS lease for all provider
writes. The browser receives only the per-project readiness proof, never a
provider token or shared master. The provider is not selected in production.
A single lost create or deploy response becomes observation-only, not a
replayed mutation. Retirement requires exact provider identity, no attached
custom domain, and repeated absence evidence. Provider project capacity is
not simultaneous preview-runtime capacity.

Before selection of the new provider, require the reviewed signer activation,
exact origin enrollment, a real Pages direct-upload canary (including actual
Cloudflare response-shape and empty asset-manifest compatibility), authenticated
browser session and HMR/isolation tests, worker credential provisioning,
automatic ownership-scoped reservation/retirement and a complete release
typecheck/build. Do not retire Fly or change the preview domain in production
until all gates pass.


The Pages-only API credential can be staged through the existing private
transport, with a canonical mode-0600 JSON file containing only `apiToken`:

```bash
bash zoe-infra/hosts/zoebuild/deploy.sh update-media-provision "$BASELINE_MANIFEST" \
  --media-secret-kind cloudflare-pages-token --media-secret-file "$PRIVATE_PAGES_TOKEN_FILE"
```

The staged token is not automatically mounted. The future reviewed activation
must provide `/run/zoebuild-cloudflare-pages-token.json` and the existing preview
master mount to the worker only, set the non-secret Pages account and capacity
settings consistently, and run the exact Pages canary before authorizing the
provider change. Keep old provider credentials and configuration until every
retained resource has been retired. Zero unresolved provisioning rows are
required before switching providers; existing browser admission remains
isolated by the selected provider. No manual Compose or environment edits.


### Exact direct-upload Pages canary

The operator canary uses the same Pages provider core and generated bundle
as the worker, but a fixed fixture identity with application routing denied.
It reads the staged local credential files without logging secrets. Use Node 24.
The read-only plan binds the account, inventory, exact hostname and bundle digest:

```bash
D=zoe-infra/hosts/zoebuild/deploy.sh
bash "$D" cloudflare-pages-canary-self-test
bash "$D" cloudflare-pages-canary plan --account-id "$PAGES_ACCOUNT_ID"
```

Review the returned fingerprint and confirm only the exact fixture:

```bash
bash "$D" cloudflare-pages-canary prepare --account-id "$PAGES_ACCOUNT_ID" \
  --plan-sha "$REVIEWED_CANARY_PLAN_SHA" --confirm
```

This creates at most one new exact Pages project, sets its HOST-DERIVED
credential (not the master), and submits the canary bundle. It checkpoints
before create/deploy in the protected local `~/.zoeskoul/pages-preview-canary`
journal. A lost result is observation-only. For interrupted execution use
`cloudflare-pages-canary resume --account-id "$PAGES_ACCOUNT_ID" --confirm`;
do not remove the journal to replay a request. An operator lock left after a
crash requires separate review that no process is running before removal.
No existing Pages project, customer source, published route, DNS or Tunnel
configuration is modified by this command.

After the reviewed signer activation and exact origin enrollment, run:

```bash
bash "$D" cloudflare-pages-canary verify --account-id "$PAGES_ACCOUNT_ID"
```

This requires current canonical deployment identity, signed nonce proof,
direct origin denial and denial of ordinary application routes. It does not
authorize browser cutover; live authenticated application and HMR tests are
still separate requirements.

### Prepare the reviewed worker credential mounts (no provider cutover)

For the next consolidated application and signer release, explicitly add
`"cloudflare_pages_worker": true` to the reviewed runtime policy alongside
`"cloudflare_preview_signer": true` and the reviewed signer digest. Preserve
all other accepted runtime/commercial/renewal settings. Staging will validate
both staged private files and run network-isolated candidate file-schema
probes. The exact current worker instance is replaced through the existing
coordinator; no new service is introduced.

Only the generation worker receives both read-only mounts
`/run/zoebuild-cloudflare-preview.json` and
`/run/zoebuild-cloudflare-pages-token.json`. The ingress signer receives
only the preview master; the editor and authority receive neither.
No policy setting in this change selects Pages, sets the preview hostname,
changes Fly credentials, or permits preview cutover. It must be retained
in later reviewed worker replacements until the Pages resources are retired.

Local regression:

```bash
cd zoe-infra/hosts/zoebuild/production/deployment
python3 -B - <<'PY'
import activation, cutover_operations, application_update, deploy
activation.pages_worker_mount_selftest()
activation.ingress_selftest()
activation.runtime_policy_selftest()
cutover_operations.media_replacement_selftest()
application_update.selftest()
deploy.media_provision_selftest()
PY
```

Build only from a reviewed exact source manifest. The subsequent activation
must still use fresh host stage/prepare/bind receipts and the existing
coordinator. After signer activation, enroll the exact bridge-only preview
origin then verify the canary. Do not change the live preview-domain/provider
settings before the separate authenticated cutover review.

### Occupied static hosting runtime migration (internal adapter)

The occupied-runtime review distinguishes active static workloads from retained
rollback artifacts and database leases. The static-only migration primitive
in `hosting_static_rollout.py` and its acknowledged rootless bridge in
`hosting_upgrade.py` preserve the exact source artifacts, dependency trees,
activation records, lifecycle records and routing grants. Only the three
runtime image identity fields in each receipt are replaced, including reclaimed
rollback receipts. The old image and original receipt bytes remain available
for explicit restoration.

The adapter requires a separately verified immutable candidate image, a
reviewed plan digest, both existing deployment locks, a drained/stopped serving
gateway, closed publication admission, a durable write-ahead journal and
signed public-route verification. It denies database-backed admissions or
retained database receipts, in-flight publication, unrecognized containers,
non-reclaimed inactive releases, and unreviewed image/receipt drift. It is
intentionally not a standalone command or an SSH forced command. A lost worker
acknowledgement is review-required, not a retry. Restoration uses only
journaled release intents. The original policy is retained before stopping
the gateway; selection is changed only after the candidate runtime checks
pass. Restoring the old image verifies the canonical routes; the known old
custom-origin failure is not treated as a successful custom-domain repair.

These are internal transaction building blocks, not an authorized release
path. The routine coordinator must bind their plan and candidate image,
provide the durable external fence and signed route verifier, distribute the
new deployment module in its exact reviewed package, and reconcile the
transaction's journal before exposing a production activation mode. The
existing empty/admission-only switches remain unchanged. New routine deployment
packages now include the root-owned rollout helper under their existing exact
package digest. Historical bound packages retain their original inventory for
read-only diagnostics. Package inclusion alone does not authorize a runtime
switch; a candidate image, plan review, coordinator fence and route proof are
still required.


### Automatic source discovery and candidate build

`bash zoe-infra/hosts/zoebuild/deploy.sh release-build --auto` is an explicit
operator authorization to release the discovered ZoeBuild source from local
`main`. The existing release builder owns source discovery, full host-free
regression, the immutable commit, an ordinary fast-forward push and the
durable CI receipt. No externally prepared manifest or revision is required.

The source scope includes tracked changes, new non-ignored source files and
linear local commits not present on origin. Sensitive paths, unreviewed
directories, symlinks, a dirty behind-only checkout, divergence, staged
changes and pre/post-regression source drift block the release. A clean
behind-only checkout may be fast-forwarded. Unknown CI dispatch outcomes
retain the existing no-replay guard. The source snapshot and build receipt
remain in the existing Git-private release receipt directory.

Without explicit component flags, a new automatic build conservatively
builds all five candidate images because Git HEAD is not evidence of what
production is running. A clean resume inherits the exact prior receipt
scope; existing explicit component flags can narrow a build when the
operator has already reviewed the required component scope.

For the reviewed application + hosted runtime repair use:

```bash
bash zoe-infra/hosts/zoebuild/deploy.sh release-build --auto --with-hosted-runtime
```

This mode does not perform stage/prepare/bind, open production admission,
change Cloudflare or database state, or request production activation.
The existing coordinator must prove the occupied runtime rollout and
production component identities before automatic activation is enabled.

### Automatic release preflight (read-only)

After a successful build, run `deploy.sh release-preflight` without copying
a revision, workflow ID or image digest. This selects the **exact current
remote main** receipt, rejects a dirty application checkout and re-proves
the completed GitHub workflow plus immutable registry image references.
It then uses the existing strict deployment SSH transport to compare the
live Web application baseline before and after Infra hosting/resource
observation. Migration inventory changes are computed from the observed
deployed revision and candidate source; this is not a database ledger proof.

The Git-private receipt `<revision>.preflight.json` records the observed
identities and remaining activation blockers. It does not confer any remote
authorization. The occupied hosting runtime, migration review (if needed),
and canonical preparation/binding remain distinct requirements. No image is
pulled or pruned, no service is restarted, no DNS is changed, and no database
migration is applied. An SSH failure or ambiguous identity stops the command.

For subsequent releases, `deploy.sh release-build --auto --preflight`
runs the same observation after the immutable build succeeds, through the
same canonical entrypoint. On the already built candidate, run only
`release-preflight`; no rebuild or push is necessary.

### Automatic retained application preparation

After the immutable application + hosted-runtime build, run
`deploy.sh release-prepare`. It revalidates the existing release-build
receipt and live preflight; no SHA, image, stage pin or runtime policy is
entered manually. This command is deliberately limited to the current
paired custom-domain, occupied static-hosting rollout and an app-only
platform component update with no migration-source changes.

The prior successful routine is discovered on Web by exact live
application container identities, and independently confirmed against the
same Infra opened journal. Its root-owned binding, manifest, package digest,
and retained controller archive are checked. Only non-secret policy and
the verified historical source archive are recovered; the existing
canonical host credential and Compose checks remain responsible for
secrets. Retain the already-enrolled signer, Runner, shared Web and
independent paired renewal service instead of repeating earlier
one-time operations. Use the established stage/prepare functions,
including Cloudflare Pages canary checks, local receipt persistence, exact
schema/ledger guards and safe image retention.

The Git-private `<revision>.preparation.json` keeps the stage and prepare
pins with an explicit intent before each host operation. A confirmed stage
can resume into preparation, but an uncertain stage or preparation must
be reconciled against the remote journal; it is never blindly replayed.
This phase may pull candidate application images and permit the existing
safe retention procedure to prune eligible unused images. It does not
replace running services, apply migrations, bind coordinator credentials
or activate the release. The hosted runtime still requires its own
coordinated image transition and route/rollback proof.

### Automatic occupied static-runtime staging

For the already-built application + hosted-runtime candidate, run
`deploy.sh release-stage-hosted`. It discovers the current main build,
revalidates live preflight and resumes the canonical application preparation.
No release hash, image digest, remote receipt pin or host selection is manual.
For a new application + hosted-runtime release, `deploy.sh release-build
--auto --stage-hosted` runs the same steps after the immutable CI build.

The existing strict update package transfer stages the runtime digest on the
rootless hosting executor only. It validates Linux/amd64 and source revision,
checks the configured disk/inode reserve, and does not prune images. The
installed independent renewal/controller, previous preparation receipts,
current runtime policy, committed project and release inventory, and domain
associations must match before and after the pull. The canonical static-rollout
plan also validates the image launcher and retained artifact/dependency bytes.
Both active and reclaimed releases are included; database-backed, uncommitted
or changing releases block staging.

The complete rollout plan (including retained receipt bytes) stays in a
root-owned private content-addressed receipt under
`/var/lib/zoebuild-deploy/hosted-runtime-staged/`. Only the plan and receipt
digests are returned to the operator. The local
`<revision>.hosted-stage.json` binds those digests to the existing app
preparation, main build receipt and verified tool package. An interrupted pull
may be rechecked because this operation only caches an immutable image and
records a plan; a previously recorded plan cannot silently change.

This command does not update the live runtime pin, remove/recreate containers,
change route grants or admission, bind the app-only coordinator, or activate
production. A future combined coordinator must consume the exact staged plan,
maintain all existing fences, verify the authorized new retained identity and
signed canonical/custom routes, and restore from the durable journal where
safe. Incompatible database leases and ambiguous activation outcomes remain
explicit blockers. Do not submit the old app-only preparation as though it
were a combined release. Run `deploy.sh release-stage-hosted-self-test` for
host-free regressions.

### Combined occupied static runtime release

For a completed immutable app + hosted-runtime build and confirmed stage, run
`bash zoe-infra/hosts/zoebuild/deploy.sh release-bind-hosted`. It discovers the
main build, prior policy and exact existing preparation and hosted stage pins.
It binds their immutable package to both hosts without authorizing maintenance.
The package digest includes the hosted stage attachment; app-only bindings
cannot substitute for this transaction.

Owner-authorized activation of that same scope uses
`release-bind-hosted --activate --accept-no-auto-rollback`. The existing
coordinator closes admission, retains independent renewal, drains workloads,
takes the fresh Web backup and switches only the staged static runtime.
Preserved route ownership and signed origin and public HTTPS root responses
must be verified before admission reopens. Exact declared primary-domain
redirects are verified without following redirects. No DNS/provider writes,
database migration, new publication, or image prune is requested.

Use `release-bind-hosted --status` or `--wait` to reattach to an already
requested activation. Uncertain dispatch and partially completed runtime
mutations are intentionally not auto-replayed or generically rolled back.
The original policy, receipts and acknowledged per-release intents remain
available for a separately reviewed recovery. This adapter does not support
active database-backed hosted releases, migrations or simultaneous Runner,
signer, or shared Web replacements. A successful activation is technical
health only, not customer acceptance of new DB publications or draft recovery.

Future authorized releases in this scope can use
`release-build --auto --stage-hosted --bind-hosted --activate --accept-no-auto-rollback`.
Omitting activation flags binds without switching production.

### Independent domain routing — rollout prerequisite (not activation-ready)

The source contract supports serving or redirecting each verified source
address independently. It adds only the nullable `BuildProject.domainRedirects`
column and an opt-in signed grant extension. Existing grants remain unchanged
while `ZOEBUILD_HOSTED_DOMAIN_REDIRECTS_ENABLED` is absent or zero. External
destinations are HTTPS hostnames; only GET and HEAD redirect, and external
destinations do not receive the original request path or query.

Do not enable the feature with a manual environment override. Before activation,
the occupied-host coordinator must prove all of the following in one reviewed
release: exact migration bytes and schema rehearsal; prior renewal coverage;
migration application under the existing publication fence; restrictive,
column-only renewal ACL delta and candidate service startup; compatible gateway
and control closure replacement with retained customer route proofs; matching
flag on Web, worker and the independent renewal owner; signed live route tests.
The current automatic retained-policy preparation does not implement that
transition. It intentionally rejects the new migration before build dispatch
when it appears in the automatic source scope. Do not bypass this check by
using a different build mode.

The automatic local regression gate includes the Runner and shared lesson
renderer as well as Web, controller, deployment and restricted renewal checks.

Admin source is included in automatic reviewed source discovery, with the
same sensitive-file and source-drift protections. The local gates require
Admin tests and typecheck, shared platform-server typecheck, and the Web
capability API regression and Web typecheck. This does not itself activate
Admin or Web services, authorize expanded capability policy writes or remove
the domain redirect migration rollout prerequisite. The production capability
availability write guard must remain closed until all readers of the shared
policy (including independent renewal) are proven compatible and reviewed
initial availability is ready to publish during the coordinated rollout.

To validate a consolidated pending main checkout before its coordinated live
transition is available, run:

```bash
bash zoe-infra/hosts/zoebuild/deploy.sh release-build --auto --review-only
```

This reuses the complete automatic regression gate (including the hosted
renewal self-test), verifies the exact reviewed domain redirect migration
bytes, and records the reviewed source snapshot in the Git-private receipt
directory. A review-only receipt never authorizes commits, CI dispatch,
migration, or production activation, and is not reused to bypass fresh
regression or the domain redirect rollout guard. Unknown, modified, or
additional migration paths fail closed.

After operator review of any workflows triggered by a main push, immutable
candidate production may be separated from activation without splitting the
customer release:

```bash
bash zoe-infra/hosts/zoebuild/deploy.sh release-build --auto --candidate-only --preflight
```

The explicit candidate-only mode rechecks migration source bytes and all
local gates, then uses the ordinary reviewed commit, fast-forward push, CI
dispatch and immutable artifact receipts. It mandates all five image
candidates and permits only the read-only preflight continuation. It never
authorizes a live migration, service replacement, staging, binding or
activation. The normal migration-bearing activation guards remain active.
The main-push workflow review is an operator prerequisite: this option does
not change unrelated external GitHub workflows or prevent their triggers.

### Canonical automated release entrypoint

Run from the production repository on `main`:

```bash
bash zoe-infra/hosts/zoebuild/deploy.sh release
bash zoe-infra/hosts/zoebuild/deploy.sh release-status
bash zoe-infra/hosts/zoebuild/deploy.sh release --activate --accept-no-auto-rollback
bash zoe-infra/hosts/zoebuild/deploy.sh release --resume
```

The first invocation discovers pending source, runs the existing mandatory
regression suite, commits/pushes approved fast-forward source, and obtains a
verified CI build receipt. An existing built receipt is reused when only
deployment-tooling corrections are pending. The build writes a
`<revision>.candidate-manifest.json` with every immutable image and its service
mapping; old verified receipts can be projected without rebuilding. The
preflight checks that projection against CI and registry identities and writes
the revision-specific automation plan. No image selection is accepted from
unverified tags. When no verified live per-component baseline exists, the
automatic build conservatively selects all five images.

Normal occupied static-hosting releases with no platform migration now support
all five images under the same coordinator. The prior completed redirect
transition's content-addressed controller is retained; its keys, disabled
predecessors, live renewal, current configuration and fresh grants must be
proved again. The old schema/ACL transition is never replayed. The current
independent renewal service and enrolled gateway control closure are retained
rather than replaced blindly. The hosted runtime image, App, Runner, signer
and shared Web are staged and bound together. The exact build receipts, live
baseline and prepared plan are pinned and drift blocks further action.

The reviewed initial redirect migration path performs its isolated rehearsal,
static runtime rehearsal and restricted renewal contract review before explicit
approval. Approval permits the existing schema-only transaction, verifies the
terminal cross-host receipt, then prepares/binds/activates the combined release.
An uncertain schema or deployment activation is monitored, never submitted
again blindly. Other migration changes, unsupported image scopes, customer
hosting topologies and changed live plans fail closed. Use the existing
explicit recovery tools for uncertain or failed maintenance transactions.

`release-status` reads local receipts and shows the selected plan; it does not
claim live health. `release --resume` reattaches to an authorized transaction or
continues immutable preparation; it does not authorize new maintenance.
`release --new` explicitly commits/builds a new source candidate even if the
current revision has a receipt. Once cross-host deployment health is verified,
the existing guarded rootful image retention routine runs. Customer runtime
and recovery assets remain separate and protected. Cloudflare Pages Admin
builds follow the main branch integration; their external deployment health
and interactive customer acceptance are not certified by the host coordinator.
Live billing mode is discovered/preserved, never switched on by release
automation.


#### Recovering a stale, unapproved publication preparation

For the five-image, no-schema coordinated route, the canonical release entry
point recognizes the exact web bind error `ROUTINE_RETAINED_PUBLICATION_DRIFT`
through a typed remote response. It does not reinterpret SSH failure, other
drift, maintenance failure, or an ambiguous activation as a recoverable error.

The controller records an immutable local supersession intent, preserves the
original preparation, hosted stage and bind receipts, and verifies the old
host package, scope and attachment under each host deployment lock. Only a
pristine run with no approval, journal, peer enrollment or other files can be
moved into the private superseded-unapproved-routines directory; the web
host may have no run at all. Production services and data are not changed.
A disconnected recovery resumes the same recorded operation. Existing image
stage pins are reused; both hosts must produce fresh preparation evidence,
the hosted runtime must pass its regular stage checks, and the new
coordinator must pass all existing cross-host publication and live checks.
There are at most two automatic supersessions per invocation. Persistent
drift, changed immutable release plans, non-pristine peers and authorized
maintenance require review. The schema/redirect and app-only hosted routes
retain their existing explicit recovery guards.

Run `release --resume` to prepare/bind without authorizing activation, and
only after a confirmed bound receipt use the explicit activation command.
No image rebuild or migration replay is part of this recovery.

### Coordinated ingress recovery during a release

Use `deploy.sh release --new --recover-ingress` for a new coordinated release,
or `release --resume --recover-ingress` for the exact built revision (retain
the original credit-funding selection if any). This does not authorize final
activation. It observes the live ingress gate before preparation and, only
for an open historically uncertain signer, stages the existing full reviewed
policy, collects the established local-ledger/transport review, and requests
the existing transport-only approval. Retirement dispatches only to Web;
the already-built Runner and other production components are not restarted.
A successful verified reopen is followed by fresh coordinated staging and
normal prepare/bind. Old stage-only receipts are archived, never overwritten;
prepared/bound/authorized receipts and unrelated identity drift are not reset.
A closed, unknown or unconfirmed gate, unresolved work, failed retirement,
or uncertain transport result stops progression. No historical provider
outcome is inferred and no external transaction is replayed. The review
still requires the explicit operator decision documented above.
