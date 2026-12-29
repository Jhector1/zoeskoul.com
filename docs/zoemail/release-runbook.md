# ZoeMail release preparation and recovery

**Activation is blocked.** The development gates in session, store, preview and AI ingress deliberately deny production. No infrastructure or entitlement is authorized here. This document records a preparation exercise. Use [V20 compatibility](v20-compatibility.md) before any later integration.

## Reconstruct the candidate

Use a clean dedicated checkout, Node 22.23.1, pnpm 10.33.0 and Python 3.11+. Review package-manager provenance, the lockfile, workspace manifests, Git status, branch and commit. Install frozen dependencies and generate the canonical Prisma client under a non-routable placeholder URL. Run the [rehearsal](acceptance.md) from the full checkout. Do not install from a mutable tag or package a developer directory.

```sh
python3 packages/platform-server/scripts/zoemail/release.py
python3 packages/platform-server/scripts/zoemail/release.py --output /private/tmp/zoemail-candidate-a
python3 packages/platform-server/scripts/zoemail/release.py --output /private/tmp/zoemail-candidate-b
cmp /private/tmp/zoemail-candidate-a/source.tar /private/tmp/zoemail-candidate-b/source.tar
cmp /private/tmp/zoemail-candidate-a/manifest.json /private/tmp/zoemail-candidate-b/manifest.json
```

Use fresh external destinations. The source tar is the tracked workspace dependency closure plus the shared color tokens, rooted at one commit, excluding the mail integration fixtures that import ZoeBuild. Keep the full checkout for tests. The JSON includes Git revision, source, build and lock digests and sorted package/version/license tuples from the installed graph. Compare on the same platform and toolchain. Recreate the inventory on the target architecture and retain actual license notices, source obligations, base OS inventory, SBOM, scan results and signatures before distribution. The archive and manifest do not certify a container.

The application and worker share apps/zoemail/Dockerfile and an approved platform Node base. Use the verified bare 64-character SHA-256 for NODE_BASE_DIGEST, obtained through the existing base-image review. Feed the archive to the builder as its context, never a live checkout. Select target acceptance only for non-production lab builds. Use a private shared loopback namespace for acceptance services and the private scanner socket. The non-root acceptance container defaults to loopback 3006. Keep all real provider and account credentials out of the build.

Only a later, reviewed, clean and verified main revision may supply SOURCE_REVISION to the release target. Require an independent source-to-main equality check by the canonical build system, protected builder, immutable base, frozen lockfile, repeat image digest check, per-platform attestations and verified rollback artifacts. Record registry digest, local image ID and source manifest separately. Test both entrypoints. The web entrypoint starts Next. For the same image use `node --import tsx src/worker.ts` in /app/apps/zoemail, one process per enabled lane. tsx is required at runtime in this recipe. Do not prune development packages without first replacing that runtime dependency and retesting. No production deployment command is provided.

## Identity, secrets and network

- Reuse central Accounts, configured origins, product audience and Redis. Only the approved exchange can grant sessions. Keep AUTH_SECRET, exchange configuration, tenant-scoped DATABASE_URL, ZOEMAIL_BUSINESS, ZOEMAIL_KEY_ID and ZOEMAIL_KEY_<id> in the authorized service secret store. Retain old envelope keys through backup expiry. Never put a mailbox password in an environment variable, argument, report, URL or model request.
- Configure verified profiles and exact account and recipient allowlists according to [Network Solutions](network-solutions-acceptance.md). Keep ZOEMAIL_LOCAL confined to development. Set the Unix socket for clamd. Keep profile hostnames public, validate complete DNS responses, pin numeric endpoints and retain TLS hostname verification. Permit only approved IMAP 993, submission 465 or STARTTLS 587, explicit resolver and approved HTTPS destinations. No broad public egress.
- Separate ZOEMAIL_GATEWAY_SECRET, ZOEMAIL_AI_SECRET, ZOEMAIL_UNSUBSCRIBE_SECRET and ingress secrets. Provide only the required secret to each role. Only ZoeBuild receives model credentials and R2 access. Use the approved public derivative map and host allowlist. Review ZOEMAIL_OPT_INS evidence independently. Leave tracking off by default. Verify real HTTPS unsubscribe origins, signing and POST before any production approval. Current generated links use mail.localhost.
- Restrict PostgreSQL, Redis, Listmonk, MariaDB and Postal to their private trust boundaries. Give each tenant its own runtime mapping and separate outbox role. Separate Postal channel keys and tenant signing trust. Do not connect a public mail route, shared runner, production DNS, SMTP relay or shared Redis for rehearsal.

## Database and service ordering

1. Capture and test an encrypted snapshot plus WAL recovery point, current migration ledger, role membership, configuration revisions, key references, published media references, queue and approval counts. Back up Postal main and message databases, signing keys, Listmonk databases, object versions and release manifests independently. Exclude raw message contents and customer addresses from operational evidence.
2. Start from the verified platform baseline. Order the 20261229 migrations as 120000 foundation, 130000 platform business access, 140000 business inbox, 150000 applications, 160000 Studio, 170000 marketing, 180000 campaigns, 190000 ready media. The last keeps the older lookup signature. Rehearse upgrades on an isolated restored copy. For new local clusters only use packages/db/scripts/bootstrap-fresh-database.py with its history and identity guards. Existing databases follow canonical migration deploy after review. Never reset schema or mark missing steps applied.
3. Reapply reviewed role grants from packages/platform-server/scripts/zoemail/roles.sql after functions exist. Verify forced tenant isolation, denied financial and identity writes, per-login grants, repeated grants, schema drift, Payment preflight and consent integrity. Never use fixtures.sql to provision an environment. Keep paywall and resource activation off.
4. Check exchange, database and web readiness. An exact-host GET /api/health should return 200 for a healthy configured development tenant and 503 on failure. Verify one-time exchange and global logout. Check clamd with actual INSTREAM. Check passive API and Postal worker and SMTP health, DB restart, signed events and non-relay network denial. Probe sync, dns, transactional, marketing and optional projection lanes through durable effects. The default lane synchronizes mail. Health of the web app cannot attest a worker.

## Capacity and operations

[V1H](v1h-review.md) records measured small batches. The verified run used two concurrent mailbox syncs, two renders, parallel admission attempts and one worker restart. Use a separate MAIL lab allocation of **2 vCPU and 4 GiB** as a starting experiment only. The entire test averaged 1.26 CPU equivalents over 186.72 seconds. A clamd process used about 0.94 GiB and the protocol process about 0.29 GiB. A 1.50 GiB single-process high-water mark and database overhead justify retesting at this allocation. Keep PostgreSQL separately monitored. Start with at least the observed nine test clients plus headroom for probes, migrations and restores. Two passive Listmonk processes sampled about 80 MiB combined. This does not size a DELIVERY host. Measure Postal, MariaDB, retries, spool retention and sink separately before assigning that host or selecting production capacity. No sustained capacity or production disk forecast follows from the 1.13 MiB mail tables. Size storage from actual growth per message and attachment, retention, replicas, WAL, backup and restore headroom. Never borrow runner or hosting capacity.

Monitor CPU, memory, scanner health and signature age, DB saturation, oldest pending work, lease expiry, authentication and DNS failures, retry distribution, uncertain states, bounce and suppression rate, storage growth, billing denials and cross-tenant errors. Back off new work on saturation. Stop dispatch immediately on scope violations, suppression drift, duplicate sends or unknown authority. Preserve signed events and redacted correlation IDs.

## Drain, restore and rollback

1. Freeze new approvals and admissions through existing controls, pause scheduled work, preserve withdrawal and event ingress, stop new claims, send SIGTERM to workers and observe active leases until settled. Record each queued, submitting and uncertain item. Never reset the journal to queued in bulk.
2. Restore into isolation without outbound network access. Verify exact ledger and digest, keys, roles, permission revocations, suppression and consent history, approvals, immutable artifacts and provider receipts. Compare counts and IDs against the protected checkpoint. Reconcile post-snapshot withdrawals and already accepted mail before resuming. Recover expired submissions as uncertain. Match verified events or Sent evidence by stable ID. No blind resend. Rebuild optional projections only after checking pending external IDs.
3. Roll back by pinned compatible previous image and matching secret references. Keep additive data, immutable revisions and keys. Close the affected lane if the older reader cannot interpret a state. Resolve through a reviewed forward migration. Never restore a stale snapshot over newer consent or send history. Require a measured recovery time and recovery point exercise.
4. Use zoe-infra/production/image_retention.py as the sole image policy. Retain current plus previous. Protect running and stopped container IDs, pending releases and shared aliases. Never authorize deletion by age. The local release tool runs only its pure planner against synthetic inventory. MAIL and DELIVERY are not authorized production cleanup roles. An approved canonical host registration, deployment lock, accepted journal, exact live pin revalidation and protected-reference inventory must precede any future cleanup. Never prune customer volumes, databases, queues, object storage, configuration or backups.

## Acceptance checklist

- [ ] Verified main, cross-product regression and migration sign-off, immutable image pair and security/license review.
- [ ] Real central login and logout across products, approved commercial policy and grants, reviewed production origins and removal of local-only assumptions through a separate approved change.
- [ ] Authorized real mailbox, [AI and credit receipts](studio-acceptance.md), actual media publication and generated application acceptance.
- [ ] [Postal](postal-acceptance.md) persistence, isolation, callback reachability, controlled delivery, signing, bounce and late suppression, approved DNS evidence preserving MX.
- [ ] Distribution clamd, signature updates, scanner outage denial and operator recovery.
- [ ] Independent host sizing, saturation and soak tests, observed worker health, backup recovery objectives, tested rollback and canonical retention integration.
- [ ] Named operator sign-off for the specific immutable release. No automatic activation.
