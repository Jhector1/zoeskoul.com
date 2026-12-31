# ZoeStorage V1 extraction

## Current implementation

This document records the extraction in chronological order. Later sections and the current contracts take precedence over early rollout notes. For the consumer map see security.md and consumers.tsv. For the operator decision see acceptance.md, qualification.md and cutover.md. Historical performance.md, evidence.txt, skips.tsv and inventory.tsv describe the early extraction only.

ZoeStorage hosts the private HTTP gateway, integrity checks, authorization projections and persistent object lifecycle. Shared storage-core supplies the canonical R2 adapter, namespace builders and existing policies. Shared storage-client carries typed, scoped requests. There is no general object URL API. The existing product schema remains the catalog. Accounts authenticates, Payments controls money and credits, Build controls project state and source, Mail controls delivery and retention decisions, and AI orchestrates provider calls. Workers, HMR, temporary files, source-head compare-and-swap and ledger transactions keep their previous local boundaries. The future Hosting contract is in hosting.md.

V1F6 uses additive views for pending originals, reserved optimization attempts, exact funded jobs, retained manifests, pins and known measurement keys. A unique buffered identity claims the first output digest. A retry can prove exact bytes by readback. No migration moves customer objects. Remote HTTP occurs outside existing catalog and accounting transactions.

V1F7 serializes the dispatch decision per key. The committed dispatch stays visible across process death. A confirmed mutation can be followed by an authorized retirement. The retirement entry prevents any subsequent writer for the same physical key. Multipart parts use the pre- and post-provider authorization queries to dispatch and acknowledge, preserving separate commits. A failed postcondition leaves the journal for explicit review. The original purge, cancellation, historical adoption, accounting and project deletion protocols remain authoritative. Retirement is disabled by default.

V1G extends the existing host controller. A drained journal and independent review bind an operator action to the same plan. Service deployment uses immutable local images, protected credentials and private networking. The legacy mode is an exclusive rollback configuration. All accepted production changes still require owner authorization and verified main provenance.

V1H1 extends that same controller to independent product and gateway versions, recurring upgrades, reviewed rollback and interrupted recovery. The completed journal is also the source of release pairs for the scheduled Web housekeeper. See cutover.md, retention.md and the current acceptance report. Reclamation remains off until qualified for the exact configuration.

## Provenance and source decisions

The clean local main tree at a51a11155aa015449f1ac570275622f698d21d52 merges
252fb92885e877ee87e08a73f3ef4d8b5d8d2a64 and ZoeAI V1.2
6f7a6b283a76466c93e7a37a05473768f44cee25. The inspected origin/main
eedcc4b496d3f31a423621554d9be123f716d485 was 37 commits behind. The reviewed
Mail snapshot 950dcecd0366abafd8f587fb5bb02d0b7ad27337 is an ancestor. In
apps/zoemail and packages/zoemail-ui the only subsequent diff was studio.ts
(2bbd067d63b4a4bcf257ad0dac1f03966ab88700). PG18 qualification is
ff606042c429a953d0766ca5e1f3fb4dc20acc8e. Ten registered worktrees were
preserved. No staging branch, ignored secrets or working edits were imported.

See inventory.tsv for the reproducible baseline path index. It is a keyword
screen, including incidental matches, not a guarantee about dynamic code.
Paths below describe the baseline. Classification numbers follow the brief.

| Area | Source and ownership decision |
|---|---|
| 1 private bytes | packages/build-application/src/cloudflareR2{ObjectStore,ServerConfig}.ts have the only application SigV4 transport, per-bucket secret files, conditional immutable creation, exact-length reads, range readback, HEAD, chunked publication and constrained deletion. Extract together. No public presigner in this baseline. |
| 1 catalog and variants | Same directory, projectMediaStorage.ts, prismaBuildMediaCatalogCore.ts, projectMediaVariants.ts, projectMediaOptimization.ts and cloudflareMediaOptimizer.ts implement signature validation, owner checks, 40-item cursor, pending-to-ready, deterministic profiles, readback and attempts. Move unchanged behind compatibility exports. Keep shared resource contracts under packages/build-contracts/src. |
| 2 key builders | Hosted release and TanStack publish assemble the same published-artifacts path. Managed checks reconstruct project-media and project-media-variants. Consolidate TS construction. Preserve SQL checks, prefix tests and historical SQL. Thumbnails use projectThumbnailIdentity.ts and a distinct replaceable JPEG policy. |
| 1 lifecycle | apps/zoebuild/src/lib/build/{durableOriginalMultipart,verifyOriginalMultipartObject,cancelOriginalMultipart,verifyCompletedOriginalPurge,projectFileOrganizationContract}.ts provide reusable phase, identity, digest, deletion and name rules. Retain byte and part limits and the existing bounded server relay. |
| 3 transaction adapters | In that directory prismaOriginalMultipartJournal.ts locks the reservation and upload, zoeOriginalMultipartAdvance.ts recovers completion, cancellation and thumbnails. ownedOriginalPurge.ts checks source, deployments, operations and revision pins before deletion. projectFileOrganization.ts, catalogSourceLifecycle.ts, promoteProjectLibraryReplacement.ts, managedImageReplacementServer.ts and prismaManagedBinaryPort.ts need the same project lock, support grant, receipt, CAS and source transaction. Keep source mutations in Build. |
| 1 capacity | packages/platform-server/src/billing/{resourceCapacityPolicy,platformResourceLedger,nativeStorageReconciliation}.ts combine fresh measurements, pending and retained bytes, previews, publication reservations, managed assets and grant periods. Keep the account lock in callers' transaction. apps/payment/canonical/zoebuild/billing/plans.ts supplies commercial policy. No second balance. |
| 3 Mail | apps/zoemail/src/{payloadStorage,publication,applications,provider,worker,inventory,delivery,sync,studio,campaign}.ts use tenant RLS, clamd and bounded MIME, SQL staging, immutable verified references, namespace checks and Mail policy. Attachments can be MIME parts. Preserve one SQL or remote payload, including MailSentArchive and form uploads. mail-private/v1 hashes the tenant and separates kind and digest. No Mail table access for AI. |
| 3 AI | packages/ai-core/src/mediaClient.ts and apps/zoeai/src/{media,store,worker}.ts own funded execution, encrypted frames and checkpoints. Build imports the generated result through the same catalog. Credential and financial authority stay outside storage. |
| 4 runtime | apps/runner/src/services/build/{previewWorkspaceStorage,sharedPreviewRegistry,tanstackDevelopmentWorkspaceWriter,previewOperationJournal,previewDependencyLayerStore}.ts, thumbnail-renderer, temporary inspection files and local browser caches stay local. Persisted preview measurements remain in capacity. |
| 3 domain | packages/db/prisma/schema.prisma contains SQL workspace snapshots, tutoring documents, accounting, encrypted AI frames and business records. Preserve in place. No Learning, Student or Teacher change. |
| 5 and 6 history | packages/db/prisma/migrations and bootstrap-fresh-database.py pin historical SQL. packages/platform-server/scripts/zoemail/verify-objects.py is operator evidence. scripts/run-isolated-billing-postgres.mjs and zoe-infra/hosts/runner/storage-audit.sh are test and host tools. |
| 7 future | BuildArtifact, BuildArtifactFile, BuildHostedPublicationOperation and deployment pins remain Hosting inputs. Future document, commerce and communications callers need explicit product authorizers, retention and resource categories before admission. No wildcard grant. |

## Boundary

One storage implementation has two entry points. Local typed ports are for
trusted server transactions and byte delivery. Private signed HTTP is for
cross-process capabilities. A service hop inside a project transaction would
break its atomicity. Do not materialize a shadow catalog or duplicate charge.
Physical identity is the scoped bucket plus immutable key. Multiple logical
references include revision manifests, pinned variants and Mail foreign keys.
A matching digest is never a cross-tenant capability. Adoption receipts are
audit evidence only and cannot authorize a read, release a hold or drive purge.

## Mail delegation boundary (V1F2)

The credential-free Mail identity and payload limits now live in
`storage-core/mailIdentity`. The local R2 adapter uses the same identity;
`persistMailObject` accepts an immutable write port, not a concrete R2 adapter.
The existing tenant lock, SQL staging, reference reservation, verified upload
and final attach transaction are unchanged. This is an extraction, not remote
Mail cutover. The local Mail inventory remains intentionally separate.

Remote Mail must preserve the production per-tenant login/RLS boundary. A
single shared Mail signing key for every tenant is not sufficient. Authorize
exact operation, tenant, kind, namespace, object key, length and digest using
a tenant-bound credential or a short-lived capability issued under the
current tenant SQL login. Recheck enabled tenant and exact journal state on
the service, deny unverified normal reads, and do not grant the storage
runtime broad Mail table access. Preserve pending bytes and the exact reserved
reference on uncertain uploads; never fall back silently after remote refusal.
Any wider authority or migration must be reviewed and tested before cutover.

### Mail capability foundation (V1F3A)

The additive grant migration defines two-minute opaque, hashed, single-claim
capabilities. `mail_storage_issue` checks the existing `session_user`, enabled
MailTenant and exact MailPrivateObject journal identity; unverified reads are
refused. Storage may claim one operation and recheck it against current state,
but cannot read Mail tables or enumerate grants. Expired grants can be pruned
in bounded batches. The role provisioning scripts grant only the respective
functions. No new object or financial authority is created. Migration 207 is
unchanged; the new migration is 208.

The HTTP data plane and production client cutover are not enabled by this
foundation. Before activation, integrate bounded byte transfer, exact digest
and namespace validation through the V1F2 identity, rechecks around I/O,
cleanup scheduling, private network transport and credential removal. Treat
bearers as secrets; do not log SQL arguments or HTTP ticket headers. A lost
response requires a fresh authorized grant, never an automatic local fallback.
The Mail caller still owns current product authorization and the final attach
transaction. Tenant revocation prevents subsequent checks, not undoing an
already committed immutable object PUT.

### Mail consumer delegation (V1F3C)

The web and archive payload callers select the same immutable persistence port.
`ZOEMAIL_STORAGE_MODE=remote` requires `ZOEMAIL_STORAGE_NAMESPACE` (the exact
existing account/bucket namespace) and `ZOESTORAGE_INTERNAL_URL`. Each read or
PUT obtains a new ticket through the current tenant's Prisma connection, after
the pending journal transaction commits. Remote failure never falls back to
local R2; the original reserve/verify/attach transactions and retained bytes
remain unchanged. Reads still require the verified journal and product checks.
Unset mode or `local` retains the existing compatibility port; unknown modes fail
closed. Configuration alone does not activate the private service.

Inventory is deliberately separate: the attested inventory lane still needs its
existing scoped LIST and verification port to account for unjournaled objects.
It must not infer absence from a journal-only remote read. Actual deployment
must bind Mail credentials on ZoeStorage, prove private network connectivity,
activate the remote mode for applicable tenant consumers and remove their R2
secret mounts (not the inventory lane). The existing deployment templates and
operator gates remain unchanged until that reviewed cutover. No existing bucket,
object key, journal ownership, capacity formula or migration changes here.

### Original inspection delegation (V1F4A)

The existing multipart completion and digest verification capability remains
separate from the read-only `/v1/original/inspect` capability. When the
existing Build storage delegation is configured, the product's bounded
format inspector uses the exact remote HEAD identity and range-read port.
The new view authorizes only verified pending originals with the original
reservation, or nontrashed ready replays with the exact settled reservation;
archived/deleting projects and foreign upload identities are excluded. Each
request is signed for its route and checked before and after R2 I/O. Range
size is bounded by the shared Build policy. The client verifies range length,
identity and transfer digest; existing whole-object SHA-256 verification and
format inspection remain required. A transport failure defers work, never
falls back to direct R2 and does not settle or release storage accounting.
Multipart writes, aborts, purge, thumbnails, publication and other media
operations remain on their current reviewed local ports. This is not a
complete Build credential cutover or a deployment authorization.

### Original multipart completion delegation

With `ZOESTORAGE_INTERNAL_URL` configured, completion now submits only the
immutable upload identity to the private service. The service derives ordered
part receipts from a restricted completing-phase view; it never accepts a
caller-supplied receipt list. The shared reconciliation algorithm checks for
an existing matching commit, reconciles an uncertain completion response, and
verifies the complete SHA-256 in bounded ranges. Authorization is checked
throughout and the receipt list is rechecked before success. Product-local
journal promotion and quota settlement remain unchanged. Begin, part writes,
cancellation and reclamation still use the existing local ports. A failed
remote completion does not retry via the local port or release a reservation.

### Original multipart creation and part delegation

In delegated Build mode the product writes the existing `starting` phase or
exact part digest journal before any remote operation. The private service
checks the owner/project/asset/write identity, current reservation and phase
against restricted views, and derives the R2 key and MIME from that authority.
A non-expiring `ZoeStorageOriginalDispatch` receipt precedes the first R2
creation; a fresh transport nonce or process restart cannot repeat creation.
Recovery only accepts positive unique evidence, never absence as authorization
to create again. Part bytes travel in a bounded binary frame (signed JSON
metadata followed by at most one canonical part); the digest and exact journal
identity are verified before R2 and authority is checked after I/O. The product
records the returned receipt in its own transaction. Remote failure retains
the hold; no local R2 adapter is instantiated by the delegated multipart service.

This is not a mixed-mode activation contract: fence legacy writers and reconcile
existing starting sessions before changing the product configuration. The
non-expiring dispatch receipt is not customer quota or a replacement journal.
Cancellation, completed-original reclamation and other storage paths remain
local until destructive-operation fencing and deployed rollback are qualified.

### Original delivery delegation (V1F4D)
The existing owner-authorized multipart download, archive and bounded text-prefix consumers use the signed original delivery route when delegated mode is configured. The separate ready-only delivery view preserves exact-ID reads of retained Trash originals without widening the inspection or write routes. Pending, purging, foreign, archived and unaccounted originals are denied. Product-side part digest verification and bounded streaming remain authoritative; a remote error never retries direct R2. Cancellation propagates from the response stream to remote range reads.

Destructive cancellation/reclamation stays on the existing reviewed port. A disconnected or crashed gateway is not proof that a previously dispatched provider mutation finished. Deployment must not remove remaining Build R2 credentials or claim complete centralization until those operations, other persistent namespaces, and runtime cutover pass their own acceptance.

### Mail inventory delegation (V1F5A)

Supersedes the earlier inventory credential exception. The existing attested
inventory worker may use the same explicit remote mode. A separate tenant-login
issued single-use grant authorizes one complete bounded listing in the configured
namespace. Exact journal audit grants allow digest/length verification of pending
objects but never return their bytes. Normal reads still require verifiedAt. All
lanes share the existing tenant DB login: grants enforce tenant isolation, not
an independent database identity per worker lane. The application retains the
inventory lane attestation. Unknown objects are metadata-only until a product
journal is created; observation never settles or deletes a reservation. The
existing 128-object fail-closed inventory limit is unchanged and canonical.
The plan-only overlay now removes the inventory credential mount too; rollback
credential files remain protected on the host. No activation or deletion path
is introduced by this change.

### Ready catalog read delegation

The Build private buffered-original and immutable-variant readers use the same
signed `/v1/catalog/read` route when `ZOESTORAGE_INTERNAL_URL` is present.
The service reconstructs the canonical key, resolves the exact ready catalog
identity with current owner/project authorization, verifies bounded byte length
and digest, and repeats authorization before returning bytes. The client also
checks the content digest and the existing product verifies its expected row
and format. The route grants no write, list or deletion capability. Preview,
editor thumbnails derived from catalog media, download/archive, document,
placement, replacement, SEO and Shopify catalog-read callers share this port.
Retained Trash exact-ID reads remain supported; pending, purging, unsettled
multipart or retiring objects are not eligible. Reads share the existing
background concurrency limit. Temporary transport failures preserve the existing
read-only recovery classification. No remote failure falls back to direct R2.

Pending original/variant persistence and reconciliation, pinned historical
managed-revision byte access, project screenshot thumbnail storage, publication
bundles and destructive reclamation retain their existing reviewed boundaries.
The absent-URL local compatibility path remains until deployment cutover.

### Project screenshot storage (V1F5C)
Current-revision and bounded three-version historical reads use the private thumbnail service when delegated. The existing Build authorization and invalid-JPEG fallback remain. A new write is admitted only against the exact running BuildRun journal, including operation UUID, replace mode, digest and current owner/revision. A non-expiring dispatch receipt is inserted before external PUT, so a lost response or new nonce cannot repeat even a mutable refresh. The product still owns its generation lock and journal completion. An uncertain write remains running and blocks deletion; this patch does not introduce automatic recovery or delegate destructive reclamation. No raw object key or R2 credential is sent by the product in remote mode.

### V1F5D — Publication artifact streaming

The hosted publication command selects `ZOEBUILD_PUBLICATION_STORAGE_MODE=remote`
explicitly. Absence of the setting (or `local`) preserves the reviewed legacy
worker for mixed-version rollout; a remote refusal never constructs the local
publish adapter. The separate opt-in `ZOESTORAGE_PUBLICATION_ENABLED=1` enables
only the private signed publication routes, with an independently provisioned
publication R2 credential (the existing `builder-publish` namespace). The
`zoe-infra/hosts/zoestorage/publication.overlay.yaml` is a render-only optional
configuration input, not an activation command.

Uploads authorize the exact running command, current saved head, activation
generation and existing serialized-byte reservation before consuming the body.
Reads authorize that same command or an exact pending retained artifact and
ready deployment, including historical releases which predate ledger adoption.
Foreign keys, other phases, archived projects, purge fences, wrong reservation
sizes, superseded intents and mismatched generations fail closed. The runtime
receives SELECT on three narrow views, never publication/ledger mutation access.

The body is streamed and hashed in bounded canonical chunks; the final chunk
is withheld until length, digest and final authority agree. Conditional PUT
and retained collision semantics are unchanged. A successful transport
acknowledgement is not settlement: the original product command still performs
immutable readback and only then settles its existing reservation. Runtime
handoff independently verifies the same immutable object. A lost response
retains evidence and the reservation; it is never translated into activation.

Two concurrent publication streams fit within the existing six background
handlers, preserving the two protected AI slots and leaving four background
slots for other work. The normal 10-second request body deadline is retained;
publication receiving uses the canonical maximum R2 deadline plus 10 seconds.
Saturation is a refusal, not silent local fallback or a new unlimited queue.
No live multi-tenant throughput, container or R2 acceptance is claimed.

Publication inventory/adoption and destructive reclamation retain their
reviewed local lanes. Activation, rollback and existing hosted runtime serving
are not moved by this change. Production configuration and credential removal
must follow an independently reviewed cutover, after the remaining consumers
have equivalent remote capabilities.
