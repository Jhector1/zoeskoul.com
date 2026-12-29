# Isolated ZoeMail acceptance

Use a private non-production checkout with frozen dependencies, Node 22, pnpm 10.33.0, PostgreSQL 18 client and server tools, OpenSSL, Redis, Python 3, Chromium, Listmonk 6.2.0 and ClamAV. Run as an unprivileged user. Supply absolute paths to trusted executables. Do not source any service environment. Use separate directories for scanner signatures and the Postal lab. Reserve loopback 3006, 55439–55441, 15541 and 15542 and leave 55433 free for media. Do not share the original worktree's generated clients or build outputs.

```sh
pnpm install --frozen-lockfile
pnpm --filter @zoeskoul/db prisma:generate
pnpm --filter '@zoeskoul/zoemail^...' run --if-present build
export LISTMONK_BIN=/path/to/listmonk
export ZOEMAIL_CHROMIUM=/path/to/chrome-headless-shell
export ZOEMAIL_CLAMD_BIN=/path/to/clamd
export ZOEMAIL_CLAMD_DATABASE=/private/path/to/signatures
export ZOEMAIL_CLAMD_CERTS=/path/to/clamav/etc/certs
lab=packages/platform-server/scripts/zoemail
bash "$lab/acceptance.sh" check
bash "$lab/acceptance.sh" media
bash "$lab/acceptance.sh" run
```

Use the distribution's default certificate directory if appropriate by omitting ZOEMAIL_CLAMD_CERTS. Verify binary sources and scanner currency independently. The launcher clears inherited service configuration and refuses local environment files at the root, DB and mail app. The media mode delegates to the existing guarded managed-binary cluster. It simulates private R2. The run mode starts two passive Listmonk processes and a second, separate PostgreSQL cluster, applies migrations, checks Payment preflight around repeat role installation, runs guarded synthetic users, the ZoeBuild agent fixture and Chromium contact site, real TLS fixtures, workers, real clamd and the signed callback tests, restores a dump, then starts ephemeral Redis and Next. It exercises the real Accounts exchange with a synthetic OAuth result. There is no live identity provider, R2 bucket, model request or external recipient.

These are bounded runs. Normal exit or foreground interrupt ends the fixtures. Wait for database shutdown before repeating. Each run uses fresh private scratch directories. After abrupt host termination check ownership, postmaster PID and data directory, loopback listeners and exact child executable paths before stopping only that run's processes. Quarantine leftover scratch directories as sensitive. Never run broad process or volume cleanup. The PostgreSQL fixture is disposable and its scripts must never be aimed at existing databases. Inspect PASS markers, tests, METRIC lines and exit status together. A skipped integration is not evidence. Do not share raw framework logs. During the browser stage the web check is GET http://mail.localhost:3006/api/health with the exact mail host. This checks development configuration, exchange storage and the enabled tenant under the runtime login. Probe each worker separately through its durable effects.

## Generated site and delivery

The ZoeBuild test runs read, mail_prepare and propose using deterministic model responses. It emits a private site.json with a reviewable form and a contact page. The form ID is generated server-side. The integration fixture applies the same reviewed fields with the authorized project and mailbox. Chromium loads the page and the compiled platform SDK through request interception. The preview grant and HTTP hop are controlled in-process. Check rejection of the hidden trap, one receipt on retry, different content rejection, revoked grants, cross-tenant rejection, rate rejection, durable inquiry, retry and Reply-To. The generated page receives no gateway credentials. The site fixture is test input, not a published site.

For the operator test use a fresh synthetic ZoeBuild project and the actual preview runtime. Configure distinct server-only application and AI bridge secrets, neither equal to preview authority. Request a native enquiry form. In ZoeMail Assistant review the returned JSON, project, template, kind and verified mailbox, then confirm once. Verify inactive before approval, submit, retry the same request key and revoke the preview grant. Inspect the form history. Use the isolated transactional server to inspect the received From, Reply-To, body and one receipt in Mailpit. Separately verify real mailbox arrival and reply only under the [authorized mailbox procedure](network-solutions-acceptance.md). Retain evidence of both. No public runtime activation follows from a preview test.

## Listmonk decision

The passive integration projects a tenant's list, eligible subscribers and inert HTML review draft, correlates external IDs, handles uncertain projection recovery and propagates withdrawals. The actual local API, token isolation, database isolation and draft status are checked. It provides an optional independent review surface for teams already using Listmonk. It duplicates personal data and adds synchronization cost. Leave it disabled unless that review is needed. Give it no mail transport, scheduling permission or outbound access. Use separate database, process, token and loopback URL per tenant. With ZOEMAIL_LIST_ENGINES configured, the projection lane with ZOEMAIL_REVIEW_ID projects one selected campaign. Run without that ID for withdrawal processing. Resolve interrupted writes by verifying the external identity with reconcileProjection before resuming. Never start a Listmonk campaign. ZoeMail owns consent, suppression, selection, approval, schedules, admission, delivery journal and analytics.

## Scanner

Use [signed ClamAV packages](https://www.clamav.net/downloads) and maintained official signatures. Install nothing into production. The local check used ClamAV 1.5.5, Apple-trusted Cisco package SHA-256 `b69eecbfc4eba394d7ee44b07abe9d0215801c14819465876b6e5c739205fb51`. Only extracted test binaries were relocated and ad-hoc signed for the temporary library path. This was not an unmodified distribution image test. Run FreshClam in isolation, require successful signature load, monitor signature age and restrict socket access. Never expose TCP clamd. For a persistent pilot provision /run/zoemail for the scanner and authorized mail group, use apps/zoemail/clamd.conf under the scanner identity and set ZOEMAIL_CLAMD_SOCKET for mail only.

The test creates two successive foreground daemons on a private socket, verifies concurrent clean INSTREAM, the [harmless EICAR fixture](https://www.eicar.org/download-anti-malware-testfile/), application oversize denial, stopped daemon and an eight-second stalled socket. Detection blocks release. There is no additional storage service for quarantined files. Reject missing, incomplete or erroneous responses. Keep original provider mail untouched. Test cross-tenant denial separately. Signature freshness, socket ownership, a healthy scan and fail-closed download are mandatory before pilot attachments.

See [Postal](postal-acceptance.md) and [AI Studio](studio-acceptance.md) for the independent gates.
