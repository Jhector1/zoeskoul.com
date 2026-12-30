# V20E22 operator runbook

**Stop before activation.** These steps describe a future owner-authorized rehearsal and release. They supersede the older development-only Mail release notes for this candidate. This branch cannot supply a production image. Never run the fresh bootstrap, fixtures, rehearsal enrollment or local engine scripts against a shared database.

## Prepare under the platform deployment lock

1. Require a signed change record identifying the business, owner, project, cluster ID, region, allowed lanes, operator and recovery point. Verify acceptance and restore evidence independently. Use the existing application update controller in `zoe-infra/hosts/zoebuild/production/deployment/application_update.py` and its exclusive `deployment.lock`. The controller does not admit Mail yet. Stop until a reviewed service registration covers plan, drift check, prepare, rollback and receipts. Never bypass the controller with a raw Compose launch.
2. Only after separate integration authorization, verify a clean authoritative main checkout and exact upstream revision. Use the protected manual `build-zoemail-image.yml` workflow with `main_candidate=true` and the reviewed bare base digest. Capture the workflow run, source, lock, build definition, platform, SBOM, base and published digest evidence. Compare OCI revision and local image ID on every host. Rehearse the web and worker commands from the same image. Require compatible pinned rollback images and verified Accounts, Builder and Web dependencies. The integration manifest is local evidence only.
3. Check out the same verified revision on the authorized control plane. The following read-only checks assume a protected directory for each fresh source archive, an operator-supplied expected SHA and the canonical version of pnpm.

```sh
set -eu
test "$(git branch --show-current)" = main
test -z "$(git status --porcelain)"
test "$(git rev-parse HEAD)" = "$REVIEWED_MAIN_SHA"
test "$(git rev-parse refs/remotes/origin/main)" = "$REVIEWED_MAIN_SHA"
python3 packages/platform-server/scripts/zoemail/release.py --output "$NEW_PRIVATE_SOURCE_DIR"
python3 packages/platform-server/scripts/zoemail/candidate-check.py
```

4. Under the lock, verify the production network and DB17 guards, private role membership and existing Payment preflight. Preserve the results of `zoe-infra/hosts/web/db17-guard.sh` and `backup-postgres.sh` in protected storage. Verify the backup target, encryption and off-host restore first. Require fresh ledger evidence from the expected cluster. Use the following commands only on protected copies of the reviewed receipts. The verifier checks the PG17 envelope and one legitimate historical rollback. Verify receipt provenance and age independently.

```sh
mail_scripts=packages/platform-server/scripts/zoemail
python3 "$mail_scripts/staging-ledger.py" --report "$BEFORE_RECEIPT" --phase before --expected-system-id "$EXPECTED_CLUSTER"
python3 "$mail_scripts/staging-ledger.py" --report "$AFTER_RECEIPT" --phase after --expected-system-id "$EXPECTED_CLUSTER"
```

Use `--phase baseline` for a separately reviewed 202-migration starting point. The 191 base requires the full reviewed 12-migration suffix. Apply only outstanding steps with the existing platform migration deployment procedure after a successful clone rehearsal. Stop for unknown names, order, checksums, failures, version drift or an unexpected pending set. Never repair history in place.

## Tenant and process isolation

- Use one fixed business per isolated deployment. There is no public tenant router. A second business behind the same public origin remains barred. Never derive a login, secret path or upstream from a browser request. Give each environment and tenant independent database identities, private networks, Mail bucket scope, engine instance, signing trust and protected files.
- Use existing central ownership and metered grants. The operator must verify active membership, resource coverage and project ownership first. After migration and the paired backup, run the reviewed role policy and cluster attestation grant on the designated server. The staging attestation SQL grants only the runtime group access to `pg_control_system()`. Review that exact grant for the target. The following are control-plane commands for an approved clone first. Use a protected libpq service and never put a password in arguments.

```sh
psql -X -w -v ON_ERROR_STOP=1 -f "$mail_scripts/roles.sql"
psql -X -w -v ON_ERROR_STOP=1 -f "$mail_scripts/staging-attestation.sql"
psql -X -w -v ON_ERROR_STOP=1 -v cluster="$EXPECTED_CLUSTER" -v database=zoeskoul \
  -v operator="$REVIEWED_LOGIN" -v business="$BUSINESS_ID" -v owner="$OWNER_ID" \
  -v project="$PROJECT_ID" -f "$mail_scripts/provision.sql"
```

- Repeat the provision check on the clone. Verify one disabled binding and two distinct logins with null passwords, no role switching, no privileged membership and an eight-connection cap each. The shared runtime cap covers the web process and all workers. Size the pool and lane count together and test exhaustion before any enablement. Require SCRAM or equivalent protected authentication, no trust entries, separate secret-manager rotations and independent activation approval. Probe each real login for RLS, other-tenant invisibility and financial, account, ownership and grant write denials. No runtime identity may run these commands.
- In a separate database per business, install pinned Listmonk 6.2.0 via its existing idempotent installer. Restrict CONNECT to the isolated role, apply `listmonk-role.sql` twice and provision only the `zoemail` API identity with the ZoeMail projection role. Run passive with no relay, no public/admin endpoint and no scheduler. Keep an operator receipt with the database identity, release, role permissions, token reference and negative probes. Match remote IDs against MailProjection after interruption. Stop for ambiguous matches. Never replay a create on uncertainty.
- Use `docker-compose.zoemail-candidate.yml` with a separate project per business. Each profile is opt-in, pulls are disabled, and the environment gates remain zero even with private files. A separately reviewed overlay and a controller plan are required. Use uid 1000, mode 0600 regular files, mode 0700 directories, no symlinks, and independent `mail.env`, `<lane>.env`, `listmonk.toml` and `zoemail-r2.json` mounts. The last file is only for web, sync, inventory and archive. Keep admin and backup credentials out of every container. No process gets IDE bucket access. Give only the projection process its passive token, and each dispatch process exactly its own channel key. Never log full config or headers.
- Keep all networks internal. The template deliberately lacks live attachments. Review per-destination egress, trusted DNS, R2 TLS and private DB/Redis connectivity separately. Require distinct Postal backends on the fixed private names and deny every relay path in the lab. Configure only private, signed event ingress. Verify scanner signature provenance, freshness and updates out of band. Mount the reviewed non-root variant of `apps/zoemail/clamd.conf` without the privilege-switch directive. Restrict the socket directory to the service uid. Probe ping, clean INSTREAM, EICAR rejection, timeout and restart. An HTTP process response alone cannot certify any dependency.
- Validate the full staged Caddy config offline before importing the exact-host candidate fragment. Confirm 404 for private application, event and administration endpoints. Reject forwarded header spoofing, insecure cookies, cross-origin POST, wrong tenant and callback replay. Keep the exact immutable publication route and unsubscribe path available during any later drain. Require independent traffic and abuse limits at ingress.

## Paired backup and forward recovery

1. Stop new admissions, images, approvals, dispatch, sync and archive writes. Drain in-flight claims with SIGTERM. Preserve signed receipts and withdrawals in a protected reconciliation queue. Record UTC cutoff, WAL position, role/permission inventory, digest pins, key versions, object namespace, journal and lease state. Preserve all pending SQL bytes. Disable deletion for the entire recovery window.
2. Produce an encrypted PostgreSQL backup and collect the object manifest from its isolated restored clone at the same cutoff. Use `psql -X -w -At -v ON_ERROR_STOP=1 -f "$mail_scripts/object-manifest.sql" > "$PRIVATE_MANIFEST"` with restrictive umask and a full read-only backup identity. Preserve the original manifest digest externally. Copy each immutable object using a separately authorized read-only backup identity and the same bounded verified transport. Name the protected files by lowercase SHA-256 of the UTF-8 object key. Pending reservations, unjournaled keys and incomplete listings require investigation and prevent cleanup. Run inventory in default dry-run mode first. After a reviewed complete listing, a separate ZOEMAIL_INVENTORY_RESERVE=1 run may record missing capacity holds. It cannot verify or publish objects. No writes to the original bucket.
3. Protect dump, manifest, objects, staging and external engine backups with authenticated encryption and independently held recovery keys. Send only to an approved immutable off-host location. Prove independent decryption in a new network-isolated recovery environment. Never incorporate private configuration, key files or tokens in a source bundle. The local CMS round trip covers fixture encryption only. There is no live copy job in this candidate.
4. Restore to empty storage and a separate PG17 clone with all workers stopped. Re-export and byte-compare the sorted manifest. Run `python3 "$mail_scripts/verify-objects.py" "$RESTORED_MANIFEST" "$RESTORED_FILES" "$EXPECTED_NAMESPACE"`. Check staged digests, actual message and attachment reads, approved image reads without the source, delivery artifacts and suppression history. Require full consistency, documented recovery point and measured recovery time.
5. Reconcile post-cutoff revocations, ownership, opt-outs, quotas, immutable approvals and remote receipts before resumption. Keep expired or interrupted submissions uncertain until independent proof. A backup or an archived request never authorizes a resend. Rebuild projection mappings only with unique remote evidence. Never restore old consent over newer withdrawals.

## Rollout and rollback

Use the approved controller to verify the current and rollback plan under the same lock. Capture current images and overlay hashes, back up and rehearse first. Admit only the reviewed tenant shell, then scanner and read-only probes, then one authorized lane at a time. Require a new acceptance receipt at every step. Keep provider delivery disabled until independent owner approval. Stop on any unauthorized read, stale inventory, scanner failure, duplicate, unknown lease, drift, suppression lag, saturation or lost event.

On failure freeze new work, preserve pending data and wait for in-flight leases. Roll back only affected services to the pinned compatible previous digest and configuration through the controller. Keep publication reads, opt-outs and reconciliation available. Never downgrade schema, discard pins or run an older process unable to interpret references. In that case keep the lane closed and deploy a reviewed forward reader or additive repair after clone testing. Recheck the complete receipt and both rollback images before reopening.

Use only the existing `zoe-infra/production/image_retention.py` planner after acceptance. Protect current plus one rollback per service, running and stopped references, pending candidates, shared digests and independent preview retention. Do not force-remove containers, prune volumes or expire objects. Mail object deletion has no authorized implementation.

## Operator-only live acceptance checklist

- [ ] Named authorization, exact main and base image receipts, compatible rollback pairs, controller registration and exclusive lock verified.
- [ ] Current PG17 cluster, migration ledger, schema, RLS, business entitlement, dedicated login and denial evidence verified on the restored clone and target.
- [ ] Private mounts, ingress and egress isolation, scanner freshness and recovery, bounded pools, worker restarts, pressure limits and soak tests verified.
- [ ] Real central SSO, revocation, interrupted logout with durable Redis recovery, replay and independent browser verified. Shared-host routing remains closed.
- [ ] Mail-only R2 credentials, immutable PUT conflict, bounded list/read, capacity, corruption, orphan quarantine, approved public derivative and paired encrypted off-host recovery verified.
- [ ] Independent passive engines and projection reconciliation verified. Postal non-relay lab, channel identity, approved domains, DKIM/SPF/DMARC and unchanged MX, one-click opt-out, event signature, deduplication, bounce and unknown submission handling verified.
- [ ] Authorized provider tests and current central pricing and accounting receipts obtained separately. No production sends, DNS mutations, payment changes or paid calls are implied by this checklist.
- [ ] Fresh consolidated report and signed operator acceptance for the exact immutable release. Rollback and forward repair rehearsed. Any missing item keeps activation closed.
