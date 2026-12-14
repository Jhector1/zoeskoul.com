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

`zoe-infra/production/image_retention.py` is the shared, read-only retention
planner. The steady-state target is one current healthy and one previous
compatible healthy image per managed service family, per Docker engine.
During preparation, retain the incoming candidate as well. The current V1
Web, worker and authority actually use two distinct older image identities;
protect both until coordinated activation and compatible rollback are verified.

`bash zoe-infra/hosts/zoebuild/deploy.sh cleanup --dry-run` inventories the
four managed registry families on the appropriate engines, protecting all
running/stopped container references and the incoming candidate. It reports
no deletion eligibility before accepted activation. `cleanup` without
`--dry-run` fails closed. The pure planner also tests accepted-release
eligibility, but there is intentionally no removal executor yet. The future
activation journal must supply exact current/previous and retained/in-flight
pins, including shared Runner consumers and hosted releases, then revalidate
under the deployment lock before targeted non-force removal. Never use a
blanket Docker prune, infer rollback from image age, or prune volumes.
PostgreSQL, Redis, Judge0, customer runtime images and other unrelated or
unidentified image families are out of this ZoeBuild cleanup preview. The
shared planner is available for future ZoeSkoul/Learning integration; their
existing deployment and workspace cleanup commands are unchanged.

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
