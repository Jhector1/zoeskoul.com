> Historical context from the earlier extraction. See the [current implementation report](implementation.md), [security review](security.md) and [release and recovery runbook](release-recovery.md) for this candidate.

# Operator handoff

**Hold production.** The current branch is a source review candidate. No registry digest or operator approval is supplied. Keep the current data plane, private mode disabled, customer reclamation disabled, and all rollback material preserved.

## Local package and main integration

1. From the handoff directory, run the read-only verification below. Compare the SHA in release.json with the bundle head, Git tar commit ID and candidate supplied by the reviewer. Keep the full-history bundle private.
2. Review the baseline diff, adapters, migrations, access grants and pending work in review.md. The package is generated with bash scripts/zoehosting/package.sh from a clean feature tree. Git archive uses a prefix containing the SHA, a Git PAX commit record and gzip without a timestamp. The script uses a new directory for each SHA and never replaces a prior delivery.
3. After the remaining implementation and acceptance work, the owner can review integration on canonical main. Confirm a clean main and exact base, compare remote ancestry without discarding unpushed commits, verify the approved feature SHA and repeat the selected checks. If main advanced, stop for conflict review, regenerate the migration and consumer inventories and retest. Do not force-reset or carry an approval to a different commit.
4. Only the owner integrates the exact reviewed revision, preserving history. Record the resulting main commit and run the complete gates on that commit. Only clean verified main can produce production candidates. Preserve the original HK backup. Consolidate the temporary branch only after owner-confirmed integration and verification. No merge, push or deployment is part of this package.

```sh
shasum -a 256 -c SHA256SUMS
git bundle list-heads history.bundle
gzip -dc source.tar.gz | git get-tar-commit-id
```

## Staging order and compatibility

| Component | Prerequisite | Acceptance and stop condition |
|---|---|---|
| Platform PostgreSQL | Canonical active host, major, port, system ID and privileges, clean migration history | Compare checksums and schema, inspect the append-only replay table, and reject any pending or failed migration. No major transition in this change. |
| Storage and AI | Existing protocols, credential files, consumer roster and compatibility receipts | Verify protected key provenance, publication grants, exact retained reads and foreground lane availability. Do not replace AI for a Hosting-only change. |
| Runner and runtime gateway | Compatible execution receipt, dependency stream, origin, admission and generation contracts | Exercise supported workloads, health, failure and restart. Retain unchanged services by exact container and image identity. |
| Signer and renewal | Compatible old and new peers, protected independent credentials and valid grant coverage | Check current public traffic and renewal during control-plane interruption. Verify signer first, renewal second only when both are in scope. |
| Hosting | New main image, private networks, restricted API/worker roles and source/worker credentials | First enrollment has no rollback digest. Require a reviewed, fenced authority transition; no automatic fallback. No simultaneous supervisors. See authority-v1i1.md. |
| Build | Verified API proof, generation-worker private switch, source preparation compatibility | Switch the editor and generation worker as a reviewed drain. Deny new work on uncertainty. Verify unchanged session and ownership checks, HMR and history. |
| Mail and other peers | Explicit declaration and no roster drift | Confirm original instance IDs and health throughout. Any new attachment requires review. |

1. Use isolated staging data, a dedicated test zone and bucket, isolated Runner and a disposable application DB. The inherited publish host and SSH policy point to existing infrastructure. **Do not run this worker against them for staging.** Supply a separately reviewed staging controller fixture with isolated routing and known hosts. Do not alter or weaken production identity checks.
2. Run the database rehearsal in acceptance.md. Before any environment rollout review the canonical migration runner, version policy and exact system identifier. Provision the new roles from scripts/zoehosting/grants.sql once as schema owner. Keep NOLOGIN until grants and revocations are qualified. Configure separate secrets outside the repository. Never copy an entire Build environment.
3. Use the normal build-images workflow on integrated main. Require a successful linux/amd64 image, isolated smoke, revision label, pinned node base, protocol 1 and GHCR digest. Prepare a local review document with the read-only command below. Also verify the effective image and job results independently. Never use a mutable tag.
4. Review zoe-infra/hosts/zoehosting/compose.yml. Provision the external control, DB and Storage networks and explicit egress policy. Do not publish ports. The API has the Build proof key, retained-source read key and protected provider file. The worker has a different publication key, retained-source read key, Runner access and only the existing restricted control key, known hosts and isolated customer DB connection material. Protect role env files as root-only and mounted secrets according to their consumer UID. Configure custom domain feature gates only after verifying the existing provider review and CNAME target.
5. Storage's optional remote cohort takes hostingCandidate and the normalized hosting Compose document. Use unexpanded env files. Supply four distinct protected single-key files via keys.zoebuild, keys.zoeai, keys.source and keys.hosting. Bind the exact matching values and the restricted Storage URL in the gateway credential file. The renderer adds only the permitted Storage env files to each process. The gateway retains sole R2 access. Build's web process must join zoehosting-private and both Build web and generation worker must explicitly select private mode. Include the exact Hosting identity in the Storage compatibility review. An ordinary old-head successor must still refuse this roster change.
6. **Stop before any cutover.** A general coordinated enrollment with canonical Housekeeper handoff and a verified drain for an existing Storage installation remains necessary. The Storage controller still raises STORAGE_CANONICAL_ADMISSION_QUALIFICATION_REQUIRED. Never delete the head, invent a bootstrap release, use historical activation scripts, bypass the lock or manually replace containers to get around this condition.
7. After the open source and staging gates are closed, rehearse the ordered transition, every retained-service check and rollback under owner supervision. Verify web access, renewal and public latency before admitting new work. A production plan requires a new reviewed main revision, current inventory, migration state, compatibility evidence, drain and explicit owner commands.

```sh
python3 scripts/ci/storage-candidate.py prepare --hosting "$RUN_ID" "$MAIN_SHA" "$DRAFT" "$OUTPUT"
```

## Companion-only controller

This is a separate change of immutable image for a known signer or hosted renewal service on a settled remote Storage head. It cannot modify Storage plans, introduce a new companion, change mounts or upgrade the full fleet. It uses the existing deploy.py interface, Storage state and Docker adapter, and Housekeeper deployment lock. Do not use this procedure for enrollment.

On a clean review workstation, the input includes revision, fromRelease and changes keyed by exact container name. Each change has ref, run_id and a one-service Compose spec with the same project and protected configuration. Use the read-only review command and independently transfer the result under operator custody as ci. The compatibility receipt must bind schema, cluster, current and successor digests, protocol 1, retained names and a successful review. Never set the review result without evidence.

```sh
controller=zoe-infra/hosts/zoebuild/production/deployment/deploy.py
python3 "$controller" hosting-companions verify-ci "$REQUEST"
```

The operator's installed host controller accepts hosting-companions plan on a protected manifest. Its digest covers the request, live IDs, Compose hashes, schema and Housekeeper configuration. Inspect the plan and evidence before any authorization. The apply interface requires the exact plan digest and a protected receipt naming all drained targets. It is unqualified for production. A signed-off receipt must reflect a real workload drain, including pending operations and independent grant coverage. The host validates receipt structure and identity. It does not contact GitHub or perform that workload drain itself.

Housekeeper checks the family, admission state, available slots, shared image consumers, disk pressure, registry proofs and dependencies before pull. The current plus immediate prior image is the intended limit for each logical track. Never evict a container dependency or customer image, volume, database or publication object. Historical event metadata is retained separately. Older release retrieval needs an immutable digest and registry proof. Keep previews under the existing two-per-user and four-global limits.

## Recovery and rollback

* **Unknown admission or lost reply.** Inspect the command, source version, generation, committed operation and activation evidence under the original owner. A new HTTP nonce must never be taken as permission to repeat provider work. Cancel only an unclaimed queued command.
* **Interrupted worker.** Freeze dispatch, inspect the exact phase and target. Reconcile the existing acknowledgement. Only the inherited safe retry or verified supersession path may proceed. Never repeat uncertain database DDL. Revoke or reconcile verification access through the original coordinator.
* **Storage, DNS or certificate failure.** Preserve the previous public route. Check immutable byte evidence and provider hostname ID, ownership, validation and TLS state. Use read reconciliation before another mutation. Do not reattach a hostname or treat a pending certificate as active.
* **Lost pull or Compose acknowledgement.** Retain the reservation, sealed head and hosting-companions journal. Compare the reviewed plan to live image IDs, instance IDs, Compose hashes and health under the same lock. Resume only the exact verified intent. An attempted replacement with the original instance still present is fenced for manual reconciliation. A fully observed replacement can advance without another dispatch.
* **Safe application rollback.** Use an existing verified retained deployment only if source, artifact, database proof and current generation are compatible. Submit a fresh restore through the authorized management path. Preserve unrelated sites and customer state.
* **Platform rollback.** Before any future promotion record the prior digest, configuration, credentials and schema compatibility per track. A reversal requires its own reviewed successor and fresh admission. Never downgrade a companion through a stale Storage rollback. First enrollment has no previous release. If rollback is unsafe or an irreversible migration has committed, keep the workload drained and qualify a forward repair against the exact observed journal. No automatic multi-service rollback is supplied.
* **Recovery exit.** Verify health, grant continuity, ownership, public routes, retained container identities and image slots. Archive evidence through the canonical controller. Do not manually discard admission receipts or force-remove Docker resources.
