# ZoeStorage operator guide

**Current transition procedure** is in cutover.md. The earlier phased instructions below describe individual capabilities and historical review steps. Never combine separate phased activations with the coordinated transition.

This candidate is isolated for review. Production remains unchanged. No production
migration, image build, external object inspection or traffic switch is approved.

## Trust boundaries

* Build checks the account, current project and effective actor. Its server owns
  source-head CAS, grant checks and workspace transactions. Reusable storage
  code lives under packages/storage-core and packages/platform-server/src/storage.
  The original import paths forward to these modules. A database transaction and
  its storage accounting stay on the same connection. Local delivery, bounded
  multipart relay, private Mail publication and the existing product workers
  still require their own narrowly scoped credentials. Never mount them into
  generated sites, browsers, previews or the AI service.
* Mail keeps tenant RLS, validation, quarantine, message and campaign semantics,
  delivery recovery and archive pins. Keep the existing clamd and payload size
  gates. Retained payloads may be staged in SQL before immutable storage.
  Reconcile with the Mail object manifest and its namespace-specific verifier.
  Restore database and object versions together. Do not discard staged bytes
  because a remote upload returned a success status.
* ZoeAI owns execution, provider credentials, encrypted result frames and
  financial identity. Only private job input images can be delegated in V1.
  A grant is a short-lived, reusable input capability for the same dispatch.
  Each transport request requires a fresh nonce. A valid grant alone cannot
  submit a job. Treat it as a secret. Outputs continue through the existing
  chunk protocol and durable Build importer. Do not retry provider dispatch
  on ambiguous completion.
* Payments sets entitlements. Use the shared ledger under account lock and
  unchanged operation key for reservations, settlement and reconciliation.
  Fail closed on stale measurements or insufficient allowance. A downgrade
  does not permit deletion. Never add adoption bytes to an existing balance.

## Provisioning after independent approval

1. Verify a clean integrated main revision and reviewed Node 22 base digest.
   Use the repository root as build context, apps/zoestorage/Dockerfile,
   bare SHA-256 NODE_BASE_DIGEST and full SOURCE_REVISION. Inspect the final
   dependency tree, labels, SBOM, UID, network and health under resource limits.
   Record the signed release digest and previous digest before any rollout.
   Never use a tag or the feature archive as a production release.
2. Use the existing private PostgreSQL cluster. Take a consistent backup with
   historical schema, roles, journals, publication references, Mail references,
   capacity and paired object manifests. Rehearse restore and compare checksums
   and row snapshots. Use the platform bootstrap for a new database because
   the historical tutoring indexes require ordered preconditions. For upgrades
   check migration status, all existing checksums and target major before
   applying the single additive 20270101000000_zoestorage_v1 migration through
   the platform migration owner. Stop on drift. Verify repeat deploy and diff.
   The two new tables are short-lived replay state and immutable observations.
   Views join the active owner and project with exact held uploads or private
   images. Existing catalog rows and customer keys remain authoritative.
3. Create a dedicated zoestorage_runtime login with no memberships or creation,
   superuser, replication or RLS bypass rights. Use scripts/zoestorage/grants.sql
   as migration owner. Verify effective grants including PUBLIC and role
   inheritance. Check that protected base tables, broad Mail data, financial
   writes and adoption rows are inaccessible. Revoke inappropriate defaults
   under reviewed change control. Use SCRAM and encrypted private links.
4. Supply ZOESTORAGE_DATABASE_URL as a postgresql URL with that username,
   percent-encoded password and single database name, without query or fragment.
   Supply independent 32-byte random lowercase hex ZOESTORAGE_BUILD_SECRET and
   ZOESTORAGE_AI_SECRET. Only the matching peer receives each. Never reuse an
   auth or AI key. Rotate in a drained window with both peers coordinated.
   Keep clocks synchronized. Requests tolerate 30 seconds skew and nonce rows
   live at least two minutes. Image grants last five minutes subject to current
   job checks. Disable body, authorization, URL query and cookie logging.
5. Configure zoe-infra/hosts/zoestorage/compose.yaml with ZOESTORAGE_DIGEST,
   ZOESTORAGE_ENV (private runtime file), ZOESTORAGE_MEDIA_FILE and
   ZOESTORAGE_PRIVATE_NETWORK. The media file must be a regular non-symlink,
   owned by the container node UID, mode 0600, at most 4096 bytes. Its JSON
   fields are accountId, bucket, accessKeyId and secretAccessKey. Grant only
   media GET and HEAD. No Mail, publication or provider key belongs here.
   Require network policy allowing only Build and AI to reach port 8078,
   plus outbound access to the intended database and private R2 endpoint
   over HTTPS. No public ingress, host port or Caddy route. Clients use HTTP
   on the private segment and pg has no TLS options in this URL contract.
   Use loopback or a protected, encrypted network or tunnel across hosts.
6. Before routing requests, GET /health and /ready must return 204. Readiness
   checks views and selected privileges. It does not probe R2. Separately
   verify a synthetic exact-scope read, stale and cross-tenant denial, and
   timeout recovery. Monitor aggregate latency, 403 and 503 rates, pool wait,
   RSS, stale holds, jobs in completing, pin mismatches and purge backlog.
   The server allows eight data handlers and 64 connections; at most six data
   handlers may verify multipart originals. AI image reads can use all available
   data slots, including the two protected from long verifications. A separate
   single readiness probe is admitted while data slots are full. A slot is
   retained until the operation settles and the response finishes or closes,
   including when a disconnected caller leaves an object read in flight.
   Excess requests receive 503 before nonce consumption. This is local handler
   isolation, not a guarantee against upstream R2 or database contention.
   SIGTERM stops new work and drains connections and admitted handlers. The process can be killed after the stop
   grace period. Verification is read-only apart from replay protection.
7. Enable AI receiving first, then Build sending. Set ZOESTORAGE_INTERNAL_URL
   to http://zoestorage:8078 on both, with matching peer secrets. When absent,
   Build uses in-process verification and the prior inline AI input. A failed
   delegated call does not switch transport. Measure maximum-size readback
   against the 900 s verification deadline and the 30 s image deadline.
   Validate private image and video input, multipart completion, Mail,
   published URLs, quota saturation, editor and preview before expanding.
   Remove the inline input and optional verification switch only after all
   submitters use grants, old jobs drain, full-size checks pass, and the
   rollback window closes. Retire forwarding imports after consumers migrate.
   Keep execution-local file reads and transaction-local adapters.

## Reconciliation and recovery

Run psql with -X and ON_ERROR_STOP against an explicitly verified restore.
Use scripts/zoestorage/inventory.sql with no variables for a repeatable-read
read-only inventory. Use an authorized complete audit reader. Partial RLS
visibility must fail. Review family totals, pending objects, invalid rows,
account measurements, reservations, pins, unresolved purges and submissions.
No object bytes are read. Verify the exact bucket mapping separately, compare
namespace manifests with provider size, digest and readback evidence and
resolve any missing or malformed entries before proceeding. This inventory
does not establish the safety of deleting or relocating any object.

After approval only, psql -X -v apply=true -f scripts/zoestorage/inventory.sql
records at most 1000 missing fingerprints per transaction. Inspect invalid and
unrecorded counts after each batch. Any invalid family blocks inserts. Pending
rows are deferred. Repeat until a fresh read shows zero eligible omissions.
Compare a consistent snapshot against preflight, including revision and pin
sets by tenant. A changed fingerprint requires investigation. Never use the
receipt as a ledger, authorization, reference count or permanent-delete signal.
Publication, thumbnails and SQL history stay on their existing manifests.

* For a lost part acknowledgement, query the upload journal and resend only
  unconfirmed bytes with the same part number and digest. Recover a lost
  completion by exact write identity, full bounded SHA-256 readback, inspection
  and locked state transition. Leave uncertain or corrupt objects private and
  capacity held. Reconcile with the same operation identity. Do not make a new
  reservation or declare success based solely on ETag.
* On interrupted replacement, recover the exact source receipt and head.
  Reject stale CAS, preserve later edits, active publication pins, variant
  references and original bytes. Keep purge fenced during restore or unknown
  deletion. Retry the journal only after checking current authority, retention,
  references and exact key. Confirm absence before releasing any debit.
  Existing product workers own scheduling and retries. No second scheduler.
* For access, integrity, ledger or publication anomalies, stop new delegation,
  pause affected writers and deletion workers, preserve evidence and compare
  snapshots. For rollback drain signed requests and grants, revert Build first
  then AI to compatible pinned releases, restore previous config and keep
  additive tables, journals and keys. Keep the service available for in-flight
  requests. Do not reverse migrations or overwrite newer rows from a dump.
  For forward recovery inspect the migration ledger and actual schema. A
  rolled-back transaction can be retried after migration-owner review of any
  failed Prisma entry. Repair partial drift additively. Rehearse on a clone,
  replay by durable identities and revalidate conservation before resuming.
* Retain at most current and one rollback release per service. Block promotion
  if removing an image would break a running container or unresolved recovery.
  Preserve digest records, backups and customer artifacts independently.
  Never run general image or volume pruning as part of this procedure.

### Mail object transport (disabled by default)

The private gateway can serve `POST /v1/mail/read` and `POST /v1/mail/put`
using the exact single-use database-issued grant in `x-storage-mail-grant`.
No caller-supplied tenant, object key or namespace is accepted. The service
claims the grant, validates the canonical object identity and namespace, and
checks the live journal and tenant both before and after bounded object I/O.
Mail reads and writes share the six background admission slots with original
verification, leaving the two reserved AI slots unchanged. No new inventory,
DELETE, broad table grants or shared Mail signing secret are introduced.

The routes are disabled unless `ZOESTORAGE_MAIL_ENABLED=1` is explicitly
configured with the separate Mail credential file mounted read-only at
`/home/node/.zoeskoul/secrets/zoemail-r2.json` and migration/role grants applied.
Use only the isolated private network; never expose these bearer endpoints
publicly or log the grant header. Do not enable this mode for production yet:
the tenant worker issuance/client integration, namespace configuration and
end-to-end restricted-role Mail acceptance remain separate cutover gates.
Existing Mail inventory and local object paths are unchanged in this slice.
On refusal, timeout or lost completion, the existing journal/source bytes
remain the recovery authority; a retry needs a fresh tenant-issued grant.

### Mail credential cutover plan (V1F3D, no activation)

The existing `deploy.py mail plan` accepts `--storage-namespace` for an offline
candidate plan only. It writes tenant Compose specifications and the paired
`storage-mail.overlay.json` for the existing ZoeStorage Compose file, with
`storage-mail.review.json` explicitly recording `activation_authorized=false`.
Normal plan, activate, first-tenant, suspend and rollback behavior is unchanged;
passing this option to any non-plan action is rejected before reading the
manifest. Do not use the candidate plan to start containers directly.

Use the exact existing Mail account/bucket namespace, not a new bucket. The
reviewed storage host must receive its existing separate Mail credential file
as `ZOESTORAGE_MAIL_FILE`; the overlay mounts it read-only at the canonical
path. No secret value is embedded in generated JSON. Every tenant gets a
distinct named `mail_storage` network. Only its object-consuming Mail lanes and
the private ZoeStorage gateway may join that network; the inventory and DNS
lanes do not join it. The inventory worker alone retains its direct Mail R2
credential mount and local mode. No non-inventory Mail worker retains that
mount in the candidate plan, and all use explicit remote mode (no fallback).
The gateway keeps the existing private database/egress network. The tenant
network must be internal and the gateway alias must be exactly `zoestorage`.

Before activation, the canonical controller must be extended with separately
reviewed exact peer membership, credential source/mode, namespace and image
checks, network lifecycle, health, drain and rollback receipts. Existing
private env files must also be checked for conflicting settings or credential
material. Run real Compose rendering, restricted-role Mail exchange and
runtime acceptance without production credentials. The plan itself neither
creates networks nor starts, stops or modifies services. Inventory credential
retirement requires its own authorized listing and reconciliation boundary.

### First-cutover runtime readiness (V1F3E, read-only)

`deploy.py mail storage-check <manifest> --release <release> --storage-plan
<reviewed-plan-directory> --storage-namespace <existing-namespace>
--storage-digest <reviewed-gateway-digest> --storage-private-network
<reviewed-existing-network>` is a root web-host inspection only. It re-renders
and compares the reviewed plan, checks the running gateway's exact release
image and source, health, privilege restrictions, credential mounts, existing
Mail namespace, and network identities. Each dedicated internal tenant network
must already exist with its tenant/scope labels and contain only the approved
healthy gateway. Inventory credential files must identify the same namespace.
It rejects partial cutovers and unexpected peers; no network or container is
created, connected, restarted or stopped. No credential values are printed.
The receipt explicitly remains `activation_authorized=false`. This is a
point-in-time check, not a lock, actual provider readback, private network
connectivity probe, or authorization to activate. A future activation must
recheck the evidence under the canonical deployment lock, validate worker
private configuration and rollback receipts, and verify real container I/O.

### Mail inventory (V1F5A)

The remote plan now includes the attested inventory lane in the dedicated
storage network and removes its credential mount. This supersedes the V1F3D
inventory exception above. The first-cutover readiness check still validates
the existing per-tenant host credential files as rollback/namespace evidence;
no file is deleted or mounted by the plan. Remote inventory fails closed on
incomplete or foreign listings, namespace drift, authorization expiry and
failed integrity verification. No object deletion or automatic local fallback.
Before any activation, qualify the new grant migration, real tenant-login
rehearsal and actual container networking. Legacy local activation remains
unchanged.
