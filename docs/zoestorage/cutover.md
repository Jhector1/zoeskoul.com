# Operator release and recovery

Status is review only. The isolated branch has no authority to activate. No customer deletion, bucket credential change, migration of a shared database or host mutation was performed. Require a separately approved, clean, verified main release and tested immutable rollback artifacts before using any mutating controller action. Rehearse with a disposable Docker host first.

## Before changing a client

1. Prove the database identity, migration and backup history. Match every existing ledger entry against migrations.sha256, including the historical ordered bootstrap preconditions. Preserve a restorable pre-upgrade snapshot. Use the canonical database deployment workflow. Never apply the synthetic fixtures to a shared database. Check schema drift after two deploy passes. Provision the isolated zoestorage_runtime LOGIN with no membership or elevated attributes and apply scripts/zoestorage/grants.sql as owner. Verify grants as that login. Do not grant direct Mail tenant, customer, resource ledger or review-table writes.
2. Run the operator inventory in report mode. Compare with immutable manifests, variant pins, historical originals and deployment references. Review adoption separately. A missing or mismatched object, unsettled reservation, unknown prior writer, unresolved multipart operation or incomplete backup blocks transition. No object rename, copy, replication or bulk delete is needed.
3. Keep the host behind maintenance admission and stop unmanaged producers first. Identify every existing worker, scheduled command, manual importer, active inventory job and container including stopped dependencies. Disable automatic restarts outside Compose. Confirm no alternate runners or credentials can write. Reconcile historical requests made before the dispatch fence. DNS or a process restart cannot provide that proof.
4. Bind the private service to the existing reviewed bridge with DB and provider egress. No exposed port. Maintain internal tenant networks and their scoped aliases. Use hosts/zoestorage/compose.yaml plus publication.overlay.yaml as the gateway inputs. A successful /ready is HTTP 204 and checks DB views and privileges. Invalid files or secret separation prevent startup. Live provider access, permissions, socket restrictions, latency and secret rotation still require separate evidence.

## V1H1 image preparation

Use the existing build-images.yml selection on a separately approved main commit. The selector follows both sides of the workspace dependency graph. For an explicit build select zoestorage. The shared mirror supplies the Node 22 digest. The production Dockerfile installs the frozen production closure and labels the revision, protocol and base. Only the SHA tag is published by this workflow. The smoke job pulls by RepoDigest, checks linux/amd64, labels, runtime user and command, then exercises startup on tmpfs with no network. It rejects privileged database configuration, shared keys and unsafe file mode. With safe synthetic credentials the real listener must deny readiness when the database is absent. Full 204 readiness is a separate host gate.

On the release preparation machine, use the authenticated read-only GitHub CLI and run `python3 scripts/ci/storage-candidate.py prepare RUN_ID FULL_MAIN_SHA draft.json release.json`. The helper requires the successful ZoeStorage job and steps on that main run, downloads its attempt-specific artifact, verifies identity and fills candidate and gateway.services.zoestorage.image. It creates a new private file. Preserve the approved artifact, run URL and generated release with the independent compatibility report. Product releases retain their own verified main provenance. No local re-tag, latest, prod promotion or locally built substitute is needed.

## Manifest and release identity

Use zoe-infra/hosts/zoebuild/deploy.sh storage on the reviewed Web controller with the matching canonical housekeeper installed. The existing production lock, direct rollout reservation and host policy remain in effect. Operating on a clean verified main release still needs owner approval. The examples in storage_release_test.fixture are synthetic. Use the actual reviewed service specs and protected files for a real rehearsal.

| Field | Required binding |
| --- | --- |
| intent, fromRelease | Use activate for first activation and successors. Use bootstrap only with no journal. Otherwise copy the completed head seal exactly. Every completion gets a fresh identity, even after a rollback to identical images. |
| host, cluster, branch, protocol | Exact hostname, PostgreSQL system identifier string, main and integer 1. |
| candidate, gateway | Exact workflow receipt and zoestorage project. Merge the canonical Compose and publication overlay. Preserve unexpanded env_file string arrays, absolute binds, explicit create_host_path false, named networks and the private bridge. Never load an expanded secret dump. |
| keys, network | Root-owned 0600 single-assignment files for zoebuild and zoeai. Use two distinct 64-hex values. The root-only gateway file has exactly those two assignments and ZOESTORAGE_DATABASE_URL for zoestorage_runtime at zoeskoul-postgres17, database zoeskoul. No mode flags in that file. |
| local, remote | Each contains versions keyed by zoebuild and zoeai with independent full source SHAs, normalized zoebuild and zoeai projects and tenants by Mail route. Use only the three active Build storage services in zoebuild-web and all five reviewed AI services in zoeai. Omit inactive profile templates. Preserve every existing named network and credential path in the local snapshot. Remote inputs precede storage injection. |
| mail, mailFile, namespace | Supply the canonical Mail manifest with its own source and rollbackSource, cluster, tenants, Mail and engine pins. Use mail_release.compose for both modes. The local template uses the previous digest. The controller compares the complete canonical render again before mutation. Keep each tenant's local credential file and the separate gateway file on the same approved namespace. |
| companions | Map exact container names to ref, revision for first-party images, and private boolean for membership of the storage bridge. Include zoeskoul-postgres17, zoebuild-web-zoebuild-ingress-signer-1, zoebuild-web-zoebuild-hosted-renewal-1, any enabled receiver, all other live services in these projects, every private peer and active clamd/listmonk engine. They stay running and keep their independent pins. |
| compatibility | Supply images keyed by Compose project name, each with exactly ref and revision, and protocols keyed by the same projects, all integer 1. Supply reviewSha256 for the exact protected JSON report containing those two maps, branch main and passed true. This report records separate testing of the mixed cohort. A matching protocol number alone cannot qualify it. |

### First AI enrollment (planning only)

For a host that has never deployed ZoeAI, an explicit boolean `firstAIEnrollment: true`
allows the read-only Storage plan to omit `local.zoeai` and `local.versions.zoeai`.
The remote bundle still requires the full five-service AI roster and exact revision.
The resulting initial AI tracks have no fabricated prior image. The declaration
is bound into the plan digest and cannot change on an existing release head.
This does not establish live absence, drain, image admission, client authority
or recovery qualification. The mutation gate remains unchanged; do not treat a
successful plan as authorization to activate.

The local baseline must prove first-only AI and Hosting projects absent, including
stopped containers identified by name, Compose project or image reference. A
cancelled reservation can be planned again without inventing prior tracks. During
interrupted apply recovery, stop only observed services from the exact approved
roster; local acceptance rejects any still-running first-only service. Stopped
candidate containers must be reconciled separately before another first enrollment.
These contracts remain offline-tested and do not lift the production mutation gate.

First-install admission now has a separate `stage-first` transition backed by the
existing sealed `reserved` journal and installed housekeeper. It accepts only
the new Storage and complete AI families, plus Hosting when present in the
reviewed plan. All three repositories must be empty or contain only their exact
reviewed candidate. Mixed revisions are bound individually. Registry proof and
Linux/amd64 revision metadata are checked, including Storage and Hosting protocol
and base labels. Existing running or stopped consumers, other operations,
unexpected local versions and changed reservations block the stage. The stage
never evicts an image or starts a container; a lost pull response is retried
against the same immutable reservation. A completed stage records exact local
image IDs in the sealed Storage head. The scheduled housekeeper continues to
fence pending Storage operations and preserve those candidate references.
The production mutation gate remains in place for all non-plan commands,
including `stage-first`: existing Build/Mail slot displacement, compatibility
evidence, credential provisioning and full live transition are not qualified.
A canceled reservation does not delete staged images; a different candidate
requires separate reconciliation. Do not invoke this internal path to bypass
the production gate.


Build holds the Build key. Only the AI media lane gets the AI key. Mail uses tenant grants. Remote clients have no R2 credential bind. A new product can change its own reference, source and reviewed environment while the other versions stay pinned. The immutable legacy snapshot, companion inventory, private network, host, cluster, keys and active service roster stay fixed across this sequence. This is a coordinated single-host stop and restart even for an independent version change. Plan topology changes separately.

## Operation and recovery

The common command is `deploy.sh storage ACTION MANIFEST`. Every mutating call requires the protected manifest, root and `--approve-plan SHA256`. Preserve /var/lib/zoebuild-deploy/storage-transition.json, storage-event-*.json, receipts and configuration backups. Each head is fsynced and atomically replaced after its predecessor is archived by checksum. The checksum detects drift. It cannot authenticate an untrusted host. A malformed or pre-V1H1 unsealed journal blocks new work. V1G was a review candidate without an authorized live deployment. Never delete a journal to bootstrap.

1. Run plan. The digest includes the exact predecessor, target and intent. Confirm the current image IDs, revision labels, release evidence, maintenance window, rollback availability and host policy. Use reserve before staging an approved image. It verifies the baseline and blocks scheduled eviction while the pending operation exists. Stage by immutable reference using the operator image process. No implicit build, pull or deletion occurs. If all images are already present, drain can also reserve. Cancel is allowed only before stopping and after the unchanged baseline verifies.
2. Run drain. It checks source, target and retained images, credentials and the complete service inventory, then stops managed clients before the gateway. Keep admission closed. Review the new challenge from the drained head. Stopped dependencies, privileged containers, unexpected consumers, drift and unapproved peers require operator investigation. Never force-remove them.
3. Reconcile using scripts/zoestorage/recovery.sql and the rules below. Preserve the review and supply a protected receipt with plan, challenge, action, unresolved as integer zero and reviewSha256. Under the same host lock the controller independently queries the primary cluster after the stop. Any unacknowledged mutation or buffered dispatch blocks activation, recovery and rollback. Never infer provider finality from a timeout.
4. Run activate with `--review RECEIPT --compatibility REPORT`. A remote destination with reclamation enabled also requires `--qualification DIRECTORY`. The controller records applying before invoking Compose. It starts only pinned services without dependencies, checks health, effective mounts, credentials, gateway permissions, network peers and 204 readiness. Confirm the completed seal, check a known object and tenant isolation, verify ledger and pins, then restore admission only after independent approval.
5. For interrupted stopping or applying, rerun drain against the original approved manifest. Obtain a new challenge and review. Retry the intended action, or use recover with its own receipt and the previously accepted destination's evidence. Recovery restores that release and its retained pair. Recovery to local requires a separate legacyReviewSha256. A failed review never authorizes a different pending plan. If any prerequisite is damaged, repair that exact dependency under maintenance first.
6. For remote rollback use a new manifest containing only intent rollback and fromRelease. Plan, drain, review and run rollback with the retained cohort's evidence. The controller selects the sealed prior remote snapshot. The outgoing release becomes the next rollback. A product that did not change keeps its last distinct image pair.
7. For explicit legacy reversal use intent legacy, fromRelease and legacyReviewSha256 in the manifest. Bind the same legacy review hash in the action receipt. Re-stage the original immutable local images if needed. Follow plan, drain, review and legacy. A retirement tombstone blocks legacy mode even when confirmed. Local clients cannot enforce that fence. Keep the gateway stopped, preserve the new schema and verify rollback credentials and product health. Ordinary deployment paths remain fenced until a valid local head exists.

## Reclamation qualification

Omit qualification by default. The controller sets reclamation to zero. Keep deletion and cancellation admission closed while disabled. Do not use direct R2 as a fallback. To qualify, run plan without qualification and retain STORAGE_QUALIFICATION_SCOPE. Obtain three independently reviewed root-owned 0600 reports named docker.json, provider.json and recovery.json. Each must bind scope to that exact value, lane to its filename stem, and passed to true. Attach real container and readiness results, separate bucket authorization and delayed completion evidence, and recovery and conservation results respectively. Set qualification.scope plus dockerSha256, providerSha256 and recoverySha256 over those exact files, then re-plan. These files and digests are checked on each destructive remote start. They are operator evidence. No local fixture supplies live provider qualification.

## Reconciliation rules

* An unanswered begin, part, complete, PUT or DELETE stays uncertain. Keep holds and journals. Group by the report's action and hashed key, then use a restricted operator context to compare the exact object key, write ID, upload ID, part receipts, digest and length with the authorized operation. Never put keys, secrets or signed grants into public logs.
* Restart the existing Build worker to reconcile starting, completing, canceling and rejected uploads. A lost begin requires the unique matching upload identity. A lost completion needs the exact committed original. For abandoned uploads with a known upload ID, use the existing owner cancellation command. No automatic new expiry policy. An absent HEAD alone cannot authorize an abort, accounting release or a replacement upload.
* Provider evidence must establish a terminal outcome and exclude delayed writes. For a proven success, independently verify the full object or part identity and finish the normal product journal. If acknowledgement is missing, an authorized database owner may record the terminal confirmation only for that exact reviewed mutation ID and key, with the external evidence retained. Review a buffered claim separately. If no durable terminal evidence exists, keep it fenced. Never clear uncertain rows in bulk, remove tombstones, or turn evidence into a second accounting ledger.
* Reissue a lost DELETE only through the same authorized journal. The object remains fenced against recreation. Check the existing absence and multipart postconditions before product settlement. Retain prior trash, variant and historic reference checks. Project deletion resumes at its journal cursor. Released, unreferenced variant and publication orphans require independent review, explicit eligibility and exact digest/size verification. There is no automatic collectible age for retained releases, catalog variants or historical manifests.
* A failed cleanup is an operator incident, never a reason to reset used bytes. Compare reservations, settled units, used and reserved account totals and the immutable source/deployment references after each recovery. Preserve operator evidence and rollback dependencies for independent review.

### First-enrollment drain binding

A first local-to-remote enrollment must have both sealed `stage-first` and `stage-consumers` receipts before drain. The receipts cover the complete remote cohort and distinct inspected image IDs. Preflight revalidates those IDs before each drain, activation and recovery attempt; missing or changed identity blocks the operation before stopping or starting services. This offline-tested binding does not qualify the production mutation gate, credential provisioning or workload drain.
