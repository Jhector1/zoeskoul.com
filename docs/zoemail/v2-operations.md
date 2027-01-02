# Operator review and recovery procedure

**Hold rollout.** No approval, credentials or production receipts are included. The feature commit is a review input. Production builds require a separately integrated and verified clean main commit. No SSH, registry writes, migrations, service changes, controller activation or housekeeping form part of this review.

## Reproduce the local qualification

Use an isolated checkout with the locked Node 22 workspace, pnpm 10.33.0, Python 3, Redis, OpenSSL, local Chromium and the existing PostgreSQL 18 toolchain. Remove inherited service credentials from the test shell. Use no real provider secrets. Run from the repository root.

```sh
export ZOE_POSTGRES_BIN=/usr/local/opt/postgresql@18/bin
export NEXT_TELEMETRY_DISABLED=1
base=packages/platform-server/scripts/zoemail
python3 -B "$base/review-inventory.py"
shasum -a 256 -c docs/zoemail/v2-migrations.sha256
pnpm --filter '@zoeskoul/web^...' --filter '@zoeskoul/zoemail^...' --workspace-concurrency=2 run build
pnpm --filter @zoeskoul/zoemail run typecheck
pnpm --filter @zoeskoul/zoemail run test --reporter=verbose
python3 -B "$base/test-runtime.py" -v
python3 -B "$base/test-scheduler.py" -v
python3 -B "$base/test-rendered-policy.py"
bash "$base/test-activation.sh"
bash "$base/test-first-tenant.sh"
export ZOEMAIL_BROWSER=1
test -x "$ZOEMAIL_CHROMIUM"
bash "$base/test-postgres.sh"
bash "$base/test-activation.sh"  # runs the two-user browser fixture when ZOEMAIL_BROWSER=1
pnpm --filter @zoeskoul/zoemail exec node tests/directoryBrowser.mjs
pnpm --filter @zoeskoul/zoemail exec vitest run --config tests/vitest.browser.config.ts
```

Supply ZOEMAIL_CHROMIUM as an absolute path and optionally set ZOEMAIL_SCREENSHOTS to a fresh absolute directory. These harnesses require exclusive local fixture ports. Run them sequentially. The full production-shaped exchange harness requires the active platform major. Do not alter the major guard or install another major. The acceptance harness creates and removes its own temporary cluster.

## Integration and image inputs

1. Verify the package hash, inner checksums, bundle prerequisites and patch base. Compare the feature tree and recorded tree ID. Review grants and all mixed-version gates. Integrate only on explicit authorization. Preserve the branch until sign-off.
2. Record the independently verified main commit, a clean checkout, resolved GHCR digests, expected linux/amd64 platform, active and rollback revisions, scanner signatures, toolchain and immutable lockfile. Archive the matching Git tree into an empty directory. Reject environment files, secret mounts, mutable build inputs and unrelated artifacts. Build Mail with the following inputs only after release approval.

```sh
test "$(git branch --show-current)" = main
test -z "$(git status --porcelain)"
test "$(git rev-parse HEAD)" = "$VERIFIED_MAIN"
test "$(git rev-parse refs/heads/main)" = "$VERIFIED_MAIN"
printf '%s\n' "$NODE_BASE_DIGEST" | grep -Eq '^[0-9a-f]{64}$'
git archive --format=tar "$VERIFIED_MAIN" > "$REVIEW_DIR/main.tar"
tar -xf "$REVIEW_DIR/main.tar" -C "$EMPTY_CONTEXT"
docker buildx build --platform linux/amd64 --target release \
  --build-arg SOURCE_REVISION="$VERIFIED_MAIN" --build-arg NODE_BASE_DIGEST="$NODE_BASE_DIGEST" \
  --file "$EMPTY_CONTEXT/apps/zoemail/Dockerfile" --provenance=mode=max --sbom=true \
  --output "type=oci,dest=$REVIEW_DIR/zoemail.oci.tar" "$EMPTY_CONTEXT"
```

3. The Mail base is `ghcr.io/jhector1/zoeskoul-node-base@sha256:<bare digest>`. Use the same released Mail image for shell, peer and worker. Build Web and Builder from this same main archive using `apps/web/Dockerfile` and `apps/zoebuild/Dockerfile` and their normal final targets. Pin their Node base tag via the reviewed BuildKit source policy. Record package mirrors and apt inputs. Stop if either mutable base cannot be verified. Retain approved dependencies for the existing Accounts, Storage, AI, Redis, Caddy, database, scanner and optional engines. No digest was invented or published here.
4. Verify image architecture, provenance, revision label, SBOM, health and recovery by exact digest. Limit each logical service to the current and rollback local release images. Before any eviction verify the exact historical manifest and required layers can be recovered from GHCR. Check every running and stopped container dependency, in-flight operation, rollback plan and journal first. If a third retained dependency would be required, halt the upgrade. Never prune shared layers indiscriminately, delete a customer object or erase a journal.

## Database change window

The platform policy currently declares PostgreSQL 17 on `zoeskoul-postgres17:5432/zoeskoul`. Local acceptance used 18.3. Rehearse on a restored protected copy of the exact target major before approval. Never point the fresh bootstrap at an existing database.

- Verify a paired database, key custody and ZoeStorage backup including approved pins, delivery and submission journals. Restore and verify reads under restricted logins. Record system identifier, primary status, ledger, function owners, schema ACLs, RLS and policy hashes. Stop on mismatch.
- Run the offline inventory checker. The exact 224-migration historical inventory digest is `26dbdb5bfb7913a26724ea6069416939bd94410e296d824ba5a55795d1aa3d5c`. The 226 predecessor digest is `c083eee88ed370a16f98f4ff24210e803daf2bb39b7fd1735a2bdf4566e48fb1`. The manifest also covers migration_lock.toml. Do not repin or use the earlier combined 203-to-224 controller for this delta. Require separate reviewed migration authority. The 228 target digest is `7be5b377c9b0d070ca31c5a84c88775363ac921279a20debd3fee68dca73a409`. Supply an offline JSON array of applied rows with name, checksum and state equal to applied to `review-inventory.py --ledger FILE`. Include the complete history. Partial groups, duplicates, unknown migrations and failed rows stop review.
- Only after approval and exact ledger verification, apply only the pending migrations in timestamp order with the canonical migration runner. The 224 predecessor needs `20270102050000_zoemail_activation` and `20270102060000_zoemail_directory` first. The 226 predecessor needs `20270102070000_mail_plan_fence` and `20270102080000_mail_runtime_order` to reach 228. Validate the target ledger, schema diff, fixed function search paths and absence of public execution. Verify the privileged function owner can administer only the intended role grants. Use an audited operator, never an application login.
- Verify the existing Mail group contract in `roles.sql`. Prepare separate SCRAM control logins `zoemail_directory` and `zoemail_activation` with no role memberships or elevated attributes. Under the reviewed grant change apply `directory-grants.sql` with psql identifiers `web_login` and `build_login` for the existing trusted services. Verify their function grants, cluster attestation and negative access tests. Restrict HBA, network and database access by service and purpose. No manually provisioned per-user login is needed.
- Personal business preparation precedes a grant if none exists. Confirm approved ZoePayment issuance, expiry and revocation for each resource before admitting users. Never run first-complimentary.sql as a general policy. Review failed activation rows and lease expiry. After correcting the cause, verify the disabled tenant, matching role and vault and use only the private activation helper with `retry mail-USER_ID`. It rejects a live lease or an enabled tenant and audits an accepted retry. Never overwrite lost custody or set enabled manually.

## Configuration and topology

The templates in `zoe-infra/hosts/web/zoemail-v2` are inactive. Render only against independently reviewed host inventory. They have no installation hook. Preserve existing Web, infrastructure and Builder host assignments. Docker IDs must resolve locally on the supervisor host. For a remote service use an existing authenticated private relay with the required local alias. Never attach a remote Docker daemon. A missing relay, unavailable private DNS, unverified isolation or an unavailable ingress proof blocks activation.

| Component | Required settings and boundaries |
| --- | --- |
| Central Accounts clients | Canonical HTTPS website, Accounts, Builder and Mail origins. Require the production Accounts policy in packages/app-config/src/accounts.ts, including central prod true, staging false, entry enabled, legacy reauthenticate, production Mail admission and trusted Mail browser origin. Preserve existing handoff and global logout authority. |
| Standalone shell | Use the reviewed Compose overlay with bare MAIL_IMAGE_SHA256 and existing private MAIL_INGRESS_NETWORK and MAIL_CONTROL_NETWORK. Mount /etc/zoemail/directory.env read-only, readable only by UID 1000 under a protected parent. Set AUTH_URL and ZOESKOUL_MAIL_ORIGIN to https://mail.zoeskoul.com, independent 64-hex AUTH_SECRET, ZOEMAIL_PRODUCTION_ENABLED=1, ZOEMAIL_DIRECTORY_ENABLED=1, ZOEMAIL_DIRECTORY_SHELL=1, ZOEMAIL_WORKSPACE_ENABLED=1, ZOEMAIL_DIRECTORY_WORKSPACE_KEY, ZOEMAIL_DB_SYSTEM_ID, restricted DATABASE_URL and ZOESKOUL_BUILD_HANDOFF_REDIS_URL. No tenant login or business setting. |
| Web | Keep the service handoff proof. Use the same directory and workspace admission and matching workspace channel key without shell mode. Remove static maps from the new profile. Preserve a separate complete rollback configuration. |
| Builder and hosted sites | Use directory admission and independent ZOEMAIL_DIRECTORY_GATEWAY_KEY and ZOEMAIL_DIRECTORY_AI_KEY with corresponding ZOEMAIL_FORMS_ENABLED and ZOEMAIL_AI_ENABLED gates. Set a unique ZOEMAIL_SITE_INGRESS_KEY in Builder and the trusted site ingress. Keep /api/zoemail/site and /api/zoemail private. Review site.caddy inside the existing hosted-site route. Reject direct public calls, strip client identity, inject the secret server-side and test platform host, verified custom domain, expiry and redirect cases. |
| Host services | Install activation.py and scheduler.py as root-owned /usr/local/libexec/zoemail-activation.py and zoemail-scheduler.py. Install runtime.py executable as /usr/local/libexec/zoemail-runtime. Keep /var/lib/zoemail/credentials root-owned mode 0700. Protect /etc/zoemail and its private files. activation.env references a TLS-verified private libpq service file and protected password file with PGSERVICE=zoemail_activation, PGUSER=zoemail_activation and ZOEMAIL_DB_SYSTEM_ID. scheduler.env sets ZOEMAIL_EXECUTION_SLOTS to a load-tested integer from 1 through 32. Only the private host helper controls Docker. |
| Tenant configuration | Root-only 0600 /etc/zoemail/directory.json carries cluster as a decimal string, bare digest, redis URL at zoebuild-handoff-redis:6379/0, canonical storage namespace, channelKeys containing WORKSPACE, AI and GATEWAY as distinct random 64-hex keys, features, capacity and peerServices. Pin a stable container name and exact image for zoeskoul-postgres17, zoebuild-handoff-redis, zoestorage, zoebuild, web and zoemail-directory. Add zoemail-ingress for publication or delivery. Never reuse keys across channels. Require the isolated network and reviewed service-to-service ACLs. |
| Providers | Start with an empty features array. Independent values are mailbox, forms, studio, ai, marketing, campaigns and publication subject to runtime dependencies. Mailbox requires a current scanner socket at /run/zoemail/clamd.sock. Pin egressNetwork to the filtered bridge ID with inter-container communication off. Enforce host firewall deny rules for metadata, local/private networks and unauthorized ports including IPv6. Require DNS policy and approved public TLS destinations. Set profiles to a global list of provider, imap, smtp and numeric port pairs. Use network-solutions or generic with IMAPS 993 and SMTP 465 or STARTTLS 587. Use reviewed oauth.GOOGLE and oauth.MICROSOFT CLIENT_ID and CLIENT_SECRET with the exact https://mail.zoeskoul.com/api/mail/oauth callback. Protect Redis with service ACLs. |
| Delivery | correspondencePolicy and deliveryPolicy are separate and closed by default. Each requires the exact value metered after policy approval. Postal and passive Listmonk require a root-only engines.json export in the private route custody directory. It binds route, publicKey as RSA public PEM, unsubscribe as a unique 64-hex secret, optional senderRecords with spf, dkim, selector, dmarc and returnPath, and allowed transactional, marketing or projection records with pinned container and unique key. Transactional requires sender. Projection requires marketing and an isolated listmonk_ plus route database. Only private authenticated webhook ingress may direct signed events to the tenant /api/events. Keep opt-out links and approved images working during suspension. Do not authorize analytics tracking implicitly. |

## Staged checks and rollback

1. Validate the merged Caddy configuration with the approved host binary. Preserve the canonical TLS host, remove forged forwarding and Mail headers, discard secrets in logs and deny internal, health, receipt and application routes on public ingress. Test negative and valid unsubscribe and image links. The Caddy fragments have not passed a local binary check.
2. Stage a compatible new peer beside the prior profile with traffic closed. For a legacy tenant retain its original business, login, storage namespace and encryption key versions. Configure the updated peer with directory mode and matching derived channel secrets before switching all callers. Never recreate the first tenant through the activation queue. Check SQL and storage probes, /api/live, then private /api/health with canonical forwarded headers and the peer route header. Test Accounts exchange, Builder and standalone with two synthetic owners. Exercise logout, suspension, transfer, scanner outage, DNS rebinding rejection, crash recovery, delivery ambiguity and unsubscribe before external authorization.
3. Rehearse private timers and lane limits using synthetic data. Inspect readiness age, failed leases, oldest due sync, scanner freshness, storage failures, quota denials and queue depth. Host state must survive restart. A changed engine or configuration fingerprint blocks new worker runs until re-preparation. Drain peers, preserve key files, rotate or re-render under the approved release and probe replacements before moving traffic. Never permit two active senders for a tenant.
4. On failure stop new admissions and outbound claims, drain or quarantine in-flight sends, retain receipt and withdrawal access, and restore the previous immutable peer, Web, Builder and ingress configuration together. Disable directory flags on rollback profiles. New tenants without a legacy route stay unavailable until a safe forward fix. Keep additive schema, roles, business bindings, object references, vaults and journals. Reconcile ambiguous sends against signed provider evidence before any retry. A paired restore requires a separate approved recovery window and a reconciliation of writes since the backup. Do not drop migrations or delete customer data as a rollback step.

`PRODUCTION_ACTIVATION=NOT_PERFORMED`

## V2H approval record and recovery

### Commercial policy

The payment worker defaults to closed. Before a separate approved release, review the existing Payment role contract and additive `apps/payment/scripts/mail-resources.sql` grant. Verify the Payment login can read only the required business columns and has its existing financial, policy and resource privileges. Use the trusted Payment policy publisher `publishMailPolicy` in `apps/payment/src/platform/mailResources.ts` with the current expected revision and the existing revision publication requirements. Product is `mail_resources`. An absent policy or an empty rules array grants nothing. Keep `PAYMENT_MAIL_RECONCILE` unset until separately approved. Its only enabling value is `1`.

* The configuration object contains exactly `schemaVersion` equal to 1 and `rules`, an ordered array of objects with exactly `plan` and `limits`. Approve the order and eligible subset of `builder.basic`, `builder.intermediate`, `builder.advanced`, `learning.monthly`, `learning.yearly`, `builder.free`. Use each once at most, free last. The first eligible rule wins. Builder paid entitlement requires the existing funded period and risk checks. Learning uses the matching customer, approved catalog price and live subscription or trial expiry. Free requires the central Builder free eligibility check and ends at the UTC monthly boundary.
* Every limits object requires decimal strings for `contacts`, `subscribers`, `audiences`, `mailboxes`, `syncMessages`, `historyMessages`, `attachmentBytes`, `storageBytes`, `businessSends`, `transactionalSends`, `marketingSends`, `campaignConcurrency`, `automations` and `providerConnections`. Each value must be a nonnegative safe integer with no leading zeros. Both mailboxes and storageBytes must be positive. Zero disables a resource. No price, grant amount or free tier is preapproved here.
* Verify initial preparation, repeated reconciliation, loss of funding, suspension, renewal, policy withdrawal and expirations in an isolated copy first. Check source keys beginning with `mail-plan:v1:`, retained consumption, unchanged invoices and absence of overlapping manual grants. The worker scans 32 businesses at a time. Allow a full pass after changes. Watch for deferred reconciliation. Existing explicit grants block automatic stacking. Revoking a policy requires a reviewed revision with empty rules. Stopping the worker alone does not withdraw an issued allowance.

### Capacity and replacement

Require a reviewed host envelope in `capacity` with exactly five positive integer fields. `tenantSlots` bounds reserved tenant directories including failed attempts. `networkSlots` bounds private and dedicated engine networks. `reserveDiskBytes` and `reserveMemoryBytes` protect the host, with additional memory for a 768 MiB tenant and one 768 MiB temporary process. `maxLoadPerCPU` gates the one-minute load per logical CPU. Size these from a measured host and the approved network pool. Monitor usage, headroom, failed leases and queue age. One admission lock covers preflight through publication. Capacity rejection defers work without consuming an attempt. Preserve disabled reservations for safe repair. An abandoned slot requires verified retirement and paired backups before reclamation.

Retain the dedicated tenant web process. A shared web process would hold multiple database credentials and defeat login-bound row security. Idle eviction needs separate draining, safe wakeup, cold-start response handling and custody tests. Until those exist, reject excess demand. No automatic eviction occurs. Capacity gates admission. Test latency separately under load.

For existing V2G private runtimes, preserve credentials, service pins, image digest, channel keys, database login, namespace and the original configuration. Add only capacity first. With timers fenced, use the private activation helper with `adopt ROUTE` for each legacy ready marker after validating its backup. Adoption requires the original config fingerprint, live exact network and committed SQL readiness. Never synthesize an active marker. The separately enrolled first customer stays on the original path. Restore missing custody from a verified backup before any attempt.

Replace the shared legacy peers map with `peerServices` in one root-owned configuration. Each alias maps to exactly `name` and `image` with an immutable repository@sha256 digest. Do not set both maps. Deploy replacements under the same reviewed name. A version change requires one new approved digest for the service. Reconciliation verifies Docker image ID, repository digest, running state, network identity and aliases before work. It visits quiet routes in turn and rechecks before worker launch. Investigate failed checks and remove unauthorized attachments only under separate change control. Never rewrite the network receipt to hide drift. Back up topology.json with the tenant directory. A startup interruption after SQL commit can be repaired by the next activation pass from the prepared marker.

### Release stop conditions

Bundle the reviewed Payment image with the Mail, Web, Builder, Accounts and shared service images listed above. Retain verified main SHA, immutable digests, preceding peer roster, policy revisions and backup receipts. Test the new directory grants and activation helper with workers stopped. Confirm the private database login, approved storage namespace, current scanner signatures and explicit egress ACLs for each authorized host and port before admitting provider access. Verify central logout, cross-tenant denial and managed service replacement on the integrated release. Do not enable delivery for an unverified sender or until commercial and provider approvals exist. Pause admission and worker timers on drift, reconcile delivery journals before resuming, restore the preceding compatible image set and matching peer configuration and preserve grant history. Never undo the additive migrations by dropping tables, roles or keys.
