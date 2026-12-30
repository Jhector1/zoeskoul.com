# V20E22 ZoeMail local integration

**Release blocked. PRODUCTION_ACTIVATION=NOT_PERFORMED.** The implementation commit is `5b75782423774513f19dce79a6d3ac99c6ebc816`. The verified starting point was clean `integration/v20e22f` at `3335e2642c15c62674d8222f6027458e9254caec`. The [local manifest](v20e22-release-manifest.json) identifies the implementation commit, complete change list and hashes. The [acceptance receipt](v20e22-acceptance.json) records subprocesses, tool versions, statuses and log checksums. The [operator runbook](v20e22-operator-runbook.md) covers recovery, rollout and the sole live checklist. No production candidate image was built or published.

## What changed

Migration `20261230150000_zoemail_publication_and_delivery` is number 203. It extends private object kinds and introduces tenant-scoped publication pins and per-attempt delivery artifacts. It adds transition checks and RLS without rewriting legacy bytes. No previous migration, payment logic or dependency lock changed. The canonical bootstrap exercises the pre-Mail boundary at 191, the 202 baseline and the final migration. The offline ledger verifier requires the reviewed suffix and historical rollback. A 202 receipt cannot certify 203.

The existing Studio accepts a copy of a ready, owned Builder image. The server checks current project authority and the source SHA-256 against the Builder catalog, scans, decodes and re-encodes a bounded raster, then scans the derivative. Only a separate publish request with the matching review hash and explicit public consent can create a pin. The input limit is 2 MB and four million pixels, with a 4096-pixel limit per axis. The derivative is a PNG of at most 1600 pixels per axis and 1 MB. This uses Next's installed Sharp dependency. Verify native resolution in the target image. No private bucket URL, signed URL or provider credential is sent to the browser.

A random publication UUID selects one derivative at the configured HTTPS origin. Reads are bounded and return a uniform error for unavailable images. Every publication is retained indefinitely, including unsent assets. The recipient path does not depend on current source ownership. New design and campaign use rechecks the Builder record. Legacy host maps operate only in test fixtures. The existing Builder assistant supplies review proposals. The integration adds no model credentials or charge path. A generated raster still requires an authorized Builder asset and explicit Mail publication. Automatic AI image generation and paid AI acceptance remain closed.

The shared signer performs conditional immutable writes, verified reads and a bounded signed tenant inventory. Two short transactions reserve and attach with source and permission checks around remote I/O. The archive worker walks up to four records per category per batch with keyset cursors. A restart re-scans remaining SQL staging. The delivery lease freezes the personalized adapter request before submission, including purpose, event fingerprint and mail fields. Archival leaves actively submitting payloads alone. A lost response stays uncertain. These bytes represent the application request and exclude transport credentials and provider-generated MIME. Ordinary SMTP submission has a separate actual MIME archive.

## Data and capacity

| Category | Retention and reason |
| --- | --- |
| MailLetter raw MIME including attachments | Synced messages up to 4 MiB use the private message journal. Pending, disconnected or ineligible rows keep SQL bytes. Drafts remain editable in SQL. |
| MailInquiry attachment | Up to 500,000 bytes use the form-upload scope. Message text, form policy, lookup identifiers and consent remain transactional. |
| MailSentArchive | Submitted MIME uses the message scope. Action status, idempotency keys and search metadata remain in SQL. |
| MailDeliveryArtifact | Up to 2 MB per attempt in SQL until verified campaign-artifact reference transition. Retries with identical bytes share a physical key. No invented history for previously unrecorded attempts. |
| MailPublication | Only the scanned derivative uses Mail media storage. Pins contain provenance and immutable references. The authoritative source remains with Builder. |
| MailDesign, MailLetter text, forms and campaigns | Bounded MJML, compiled HTML, plain text, revisions, hashes, search fields, selection, consent and suppression are queryable or approval-critical. Exports assembled for browser download create no independent persisted export binary. |
| Other metadata | Tenant and project bindings, grants, encrypted mailbox credentials, attachment descriptors, approvals, events, projections, leases, audits and reconciliation IDs remain in PostgreSQL. |

Logical admission counts message, design, submission, inquiry and delivery records plus unique reserved media bytes. A separate physical bound counts each tenant/kind/digest reservation once, including pending, verified and unreachable objects. Both limits use existing grants. Do not add these two measures together. Repeated logical attempts consume logical capacity even when one physical key is shared. Inventory checks a maximum of 128 database keys and 128 listed keys, validates remote bytes and rereads the database view. It refuses incomplete listings. An unknown listed key adds to the dry-run held total and quarantined count. The default report is read-only. With ZOEMAIL_INVENTORY_RESERVE=1 the inventory lane can also insert pending holds under the tenant lock. It rechecks the journal before insertion and never marks listed objects verified. Only a later authorized persistence operation with matching source and verified readback can attach them. Freeze writes on discrepancies. A larger namespace needs paginated reconciliation before admission.

**Destructive cleanup is disabled.** There is no DELETE path, lifecycle expiry, inferred free space or destructive race test. All reservations, pins and backups stay on hold. A future design needs a durable deletion fence, write and restore exclusion, fresh references, lease and approval checks, independently verified backup holds, idempotent retries and verified absence before releasing capacity.

## Disabled configuration

All new capabilities are off unless explicitly enabled. Never use development mode in production. The candidate overlay hard-disables activation. It has no public ports and supplies no production connections or credentials.

| Setting | Admission rule |
| --- | --- |
| `ZOEMAIL_PRODUCTION_ENABLED` | Requires 1, production Node, no local, staging or preview mode, central production Accounts with staging false, explicit entry, reauthentication, reviewed website, Accounts and Mail origins, trusted browser origin and exact callback. Mail uses its own AUTH_SECRET. |
| `ZOEMAIL_BUSINESS`, `ZOEMAIL_RUNTIME_LOGIN`, `ZOEMAIL_DB_SYSTEM_ID` | One fixed business and one restricted PG17 runtime identity. Use protected DATABASE_URL and private Redis configuration. Verify the actual primary, database, role, RLS and business before use. No browser-selected tenant routing. |
| `ZOEMAIL_PRODUCTION_STUDIO`, `ZOEMAIL_PUBLICATION` | Separate 1 opt-ins for manual Studio and publication. Staging uses its own existing Studio gate. Preserve publication reads on already advertised origins. Never use the legacy URL map for hosted access. |
| `ZOEMAIL_R2_ARCHIVE`, `ZOEMAIL_SENT_ARCHIVE`, `ZOEMAIL_DELIVERY_ARCHIVE` | Independent 1 opt-ins for background migration, ordinary submission capture and delivery attempts. The private Mail configuration lives at `~/.zoeskoul/secrets/zoemail-r2.json` with owner-only 0600 access. No IDE fallback. |
| `ZOEMAIL_WORKER_ENABLED`, `ZOEMAIL_LANE` | Hosted workers require 1 and an explicit lane. Archive also requires R2. Inventory defaults to a dry run. The optional reservation mode can only add holds. Production mailbox sync and direct ordinary send remain closed. Staging sync retains its own admission. |
| `ZOEMAIL_PROJECTION_ENABLED`, `ZOEMAIL_LIST_ENGINES` | Projection requires 1 and one tenant with passive mode, API user zoemail, fixed http://listmonk:9000 and database listmonk_ followed by the first 32 hex digits of the business SHA-256. A specific review uses ZOEMAIL_REVIEW_ID. The continuous path processes withdrawals. |
| `ZOEMAIL_DNS_READ`, `ZOEMAIL_SENDER_PROFILES` | DNS lane reads only on explicit opt-in. Require current approved ownership, SPF, DKIM, DMARC and return-path checks. No DNS mutation. |
| `ZOEMAIL_DELIVERY_ENABLED`, `ZOEMAIL_POSTAL` | Dispatch requires 1, R2 and delivery capture, one tenant and one channel, exact http://postal-marketing:5000 or http://postal-transactional:5000 and dedicated key. Require ZOEMAIL_POSTAL_PUBLIC_KEY, separate ZOEMAIL_UNSUBSCRIBE_SECRET and no local hook secret. Keep opt-out verification available during drain. Test sends and local dispatch still require ZOEMAIL_APPROVED_RECIPIENTS. |
| `ZOEMAIL_CLAMD_SOCKET` | Private scanner socket only. Require maintained signatures, bounded stream and clean result. Fail closed on timeout or outage. |

Browser logout atomically saves the current browser's linked hashes and removes its Redis lease. A matching unexpired signed token can retry the restricted PostgreSQL revocation after an interruption. The retry never issues a continuation, restores a session or rotates the account epoch. Its recovery window is the original lease TTL. Redis loss beyond that window has no autonomous durable repair worker. The isolated fixture restarts Redis using append-only persistence and synchronous fsync. Require durable non-evicting Redis with tested failover before production.

Provisioning admits a project only through the existing business graph and metered grants. It creates a disabled tenant and dedicated runtime and outbox logins. No password or financial grant is issued. Listmonk remains a passive projection. The database mapping and API identity require operator provisioning in the dedicated instance. Projection pending rows and compare-and-set receipts stop duplicate creation. An interrupted creation needs a reviewed remote ID. No live engine provisioning controller or trusted shared-host routing is claimed.

## Local reproduction

Run from the verified checkout with the preinstalled frozen workspace. No installation or dependency edits were needed. Prisma generation and the DB build were required for the additive schema. The single command after selecting tools is `bash packages/platform-server/scripts/zoemail/acceptance.sh final`. Here is the exact local tool selection and invocation. These paths describe disposable tooling on the acceptance machine and are not deployment defaults.

```sh
export PATH="/Users/admin/.nvm/versions/node/v22.23.1/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
export CI=1 NEXT_TELEMETRY_DISABLED=1 npm_config_offline=true
export PATH="/private/tmp/zoe22pg/package/native/bin:/usr/local/opt/postgresql@18/bin:/usr/local/opt/openssl@3/bin:$PATH"
stack=/private/tmp/zoemail-hi.QzbUYvCV
av="$stack/extract/clamav-1.5.5.macos.universal-programs.pkg/Payload/usr/local/clamav"
export ZOEMAIL_PG17_BIN=/private/tmp/zoe22pg/package/native/bin LISTMONK_BIN="$stack/listmonk" ZOEMAIL_CLAMD_BIN="$av/sbin/clamd" ZOEMAIL_CLAMD_DATABASE="$stack/signatures" ZOEMAIL_CLAMD_CERTS="$av/etc/certs" ZOEMAIL_CHROMIUM="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
export ZOEMAIL_COMPOSE="$stack/docker-compose-darwin-x86_64"
bash packages/platform-server/scripts/zoemail/acceptance.sh final
```

The harness writes owner-only logs and a JSON report under `tmp/v20e22/run-*`. It checks the server binary and connected server version. The PostgreSQL 18.3 executables used were clients only. Both servers were PostgreSQL 17.12. The one-time central grant was synthetic. Chromium, the Mail Next runtime, cookie handling, Redis and PostgreSQL were real. Loopback SMTP and IMAP used controlled test peers. The Postal response fixture and signed R2 fixture used synthetic storage and recipients. No live Cloudflare, identity provider, mail provider or model was contacted.

The wrapper returns 1 on a failed assertion and 2 when only required infrastructure or live gates remain blocked. The local run cannot issue a production acceptance. Each test total counts the latest run of a gate and can include overlapping suites. Standalone shell checks, Python unit tests and browser layout checks are separate.

## Verification results

| Gate | Observed result |
| --- | --- |
| Canonical bootstrap, database repeatability | PASS. PG17.12, all 203 checksums and names, schema diff, repeat deploy, historical sequence, 191 and 202 upgrade boundaries. Repeated role grants, restricted login denials, repeated control-plane enrollment and unchanged Payment preflight. |
| Ledger and ingress checks | PASS. Ledger accepted 3 and rejected 10 fixtures. Staging route comparison accepted 2 and rejected 12. No remote preflight was run. |
| Dependency selection | PASS. Nine Python tests. A separate graph check on the actual changed paths selected Web, Accounts and Runner and identified manual Builder and Mail candidates. |
| Shared auth, app config and signed storage | PASS. 236 Vitest cases. |
| Mail stack | PASS. 136 passed, 3 skipped in the accumulated stack invocations. These include 121 Mail tests, 13 business, Builder and platform cases and two logout and SSO cases. Two skips are the logout and SSO cases deferred until the Redis and browser fixtures were ready. They ran in separate processes across a Redis restart. The third is pricing, explicitly exercised separately below. Desktop and mobile layout fixtures also ran. |
| Backup and restore | PASS on isolated fixture. Compared five verified objects, encrypted/decrypted dump, exact references, submission archive, staged marketing payload and delivery journal. An approved synthetic campaign referenced the published derivative. Removing its synthetic Builder asset in the restored clone left the pin and bytes intact. |
| Engines and scanner | PASS on local peers. Two passive Listmonk instances and denied cross-access. Real ClamAV restart, EICAR, clean file, stalled and unavailable socket. Controlled SMTP/IMAP, local Postal HTTP fixture, interrupted dispatch, consent and projection tests. |
| Typechecking and regressions | PASS. DB, app-config, build-application, zoemail-ui and zoemail typechecks, plus payment, provider-contracts, build-materializer, platform-server, Accounts, Builder and Web in the regression command. 2,313 passed and 83 conditional skips. |
| Candidate packaging and Compose | PASS offline only. 25 workspaces and 578 dependency version/license entries, synthetic retention planner, ten disabled candidate services and Postal configuration. |
| Builder pricing | FAIL. One passed and one failed with the existing expired policy. |

**Overall local result is FAIL. Release is BLOCKED.** Across the latest gate invocations Vitest reported 2,686 passes, 1 failure and 86 skips. The reproducible denial is the current central AI price check. No skipped case counts as a pass.

During development, acceptance caught missing workspace setup, a TypeScript test cast and a stale mobile locator. A previous browser preview returned HTTP 429 while redundant Studio catalog loads occupied both available slots. Studio now cancels a discarded mount's automatic request. The browser fixture waits for the catalog result and uses the current accessible navigation label. No server limit or expected response was relaxed. The final combined run used the corrected source and returned 1 on the pricing gate.

## Open gates and limitations

- **FAIL**. The optional Builder test was run explicitly with `ZOEMAIL_CHECK_PRICING=1`. `AI_BILLING_REVIEW_PRICE_VERSION_MISMATCH` is the central policy denial. The pilot's existing effective-until is 2026-12-14 02:03 UTC. No extension, billing change or provider call was made. An owner-approved current price review is required.
- **BLOCKED**. No usable Docker engine for the actual Postal and non-relaying sink lab. Compose rendering validates configuration only. The separate existing billing lab has its own credentials and was not opened. The isolated identity and billing regression covers offline behavior only.
- **BLOCKED**. No authorized real namespace inventory, scoped live R2 credential acceptance, encrypted off-host copy or independent recovery test. No object deletion or cleanup race safety claim. Recovery tests cover a stopped-writer synthetic cutoff. Pending reservations block complete object verification until reconciled.
- **BLOCKED**. Single-tenant topology only. Production exchange, Redis durability across failure, real role rotation, network and scanner signature deployment, engine provisioning receipts, worker saturation and sender verification need independent acceptance. Production campaign creation, ordinary provider access, AI and routing across multiple businesses stay closed. Never use development allowlists or flags to open them.
- **BLOCKED**. No main release, production controller registration, immutable image or rollback digest, registry promotion, live migration, DNS operation or operator activation. The candidate profiles remain disconnected and disabled. The operator checklist is in the runbook.
