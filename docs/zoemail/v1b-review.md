# V1B · Connected business mail verification

Local feature branch, starting at 0e2950a18. **Live Network Solutions acceptance and production activation remain open.** No remote push, main integration, deployment, customer access, DNS, MX, Payment plan or commercial resource changes. See [V1A.1](v1a1-review.md) for authority changes and [the operator procedure](network-solutions-acceptance.md) for scenario A.

## Inventory and ownership

- `apps/zoemail/src/app` adds the native React dashboard, connection and composer dialogs, inbox, reading view, settings, responsive CSS with shared Zoe tokens, layout and mail API. The Accounts start route and Next configuration restrict request diagnostics. Package manifest, pnpm lock, local declarations, ignore rules, Vitest configuration and tests support the application.
- `apps/zoemail/src/{network,vault,provider,store,commands,sync,worker}.ts` separate endpoint checks, credential use, protocol adapters, scoped storage, operations, recovery and background processing. The original provider owns hosted mail. ZoeMail owns local metadata, drafts, signatures, synchronization and submission history. Nothing automatically turns a correspondent into a subscriber.
- `packages/db/prisma/schema.prisma` and `20261229140000_zoemail_business_inbox` add MailBox, MailFolder, MailLetter and MailAction. An enabled tenant login restricts rows. A private registration function binds a verified mailbox to a business and issues initial, audited mailbox grants. Personal draft rows carry their author's ID. The migration and hashes are additive. The bootstrap script and guide now cover 194 migrations.
- `packages/db/src/zoeGenerationOwnership.ts` exposes a disjoint mail lock using the existing PostgreSQL ownership primitive. The product role and rehearsal changes are in `packages/platform-server/scripts/zoemail/{roles.sql,test-postgres.sh}`. The docs under `docs/zoemail` record both milestones. Use `git diff --name-status 0e2950a18 HEAD` at the review commit for exact paths.
- Main was still 1a99432ef at review. Reconcile the shared DB client, manifest and migration order, ownership helper, Accounts host and ticket policy, explicit grants, product origin configuration, dependencies and Payment preflight with the final V20 revision before integration. No code was imported from an unfinished release.

## API and limits

`POST /api/mail` takes same-origin JSON. A signed Accounts token, live business membership and current grants are mandatory. Start with `action=list` and echo the session stamp with other actions. The server derives actor and business. JSON returns result and stamp or a bounded error code. Downloads return private attachment bytes.

| Actions | Boundary |
| --- | --- |
| list, read | Explicit mailbox read rights, 40 results per page, bounded cached search, up to 25 related messages from the same mailbox |
| profile, connect | Workspace connect right, preapproved domain and account, six attempts per business in ten minutes, successful TLS login to both services before persisting credentials |
| sync | Explicit sync and read permissions. The worker rechecks the originating member without needing a browser |
| signature, seen, flag, move, disconnect | Manage permission. Provider edits additionally read the message and check UIDVALIDITY. MOVE requires provider support. Disconnect clears secret, folders and provider cache while retaining hidden local drafts and audit |
| draft, discard, send | Write scoped drafts. Require explicit send permission, enforce a rolling 24-hour business limit, approved envelope of at most ten recipients, transactional suppression and fixed From. No campaign or generated-app relay |
| download | Re-fetch by UID, match SHA-256, validate name, type and size, require scanner approval. No remote attachment URL or public media storage |

Sync scans up to 100 selectable folders, at most 500 recent metadata rows per folder and 50 new MIME sources per pass, further bounded by grants. Each source is limited to 4 MiB. Storage is charged conservatively by source bytes plus local draft size. New content, flags, deletions and the UID cursor commit together by folder. UIDVALIDITY change rebuilds the window. A renamed folder is rediscovered and reindexed. Missing bodies remain eligible for backfill. IDLE waits up to four seconds when available, then normal polling resumes after 45 seconds. Backlog accelerates polling. A 100-second database lease and session lock prevent concurrent work. The worker drains on termination, pauses after six transient failures and stops authentication retries until reconnect.

A send is journaled before submission with a request key and payload fingerprint. Reuse returns the prior status. Ambiguous responses stay uncertain, stale submitting rows become uncertain on sync and a matching Message-ID in Sent supplies evidence. A copy cannot establish inbox delivery. Provider-managed filing is the default. Optional client filing checks the discovered Sent folder before APPEND. Reconcile missing or delayed copies with the provider before manual action. No automatic resend.

## Security and limitations

Server-only secrets use AES-256-GCM with random nonces and identity and server binding. Credentials are entered once and never returned. Tenant runtime logins are trusted service identities. RLS isolates tenants, while the service enforces member and mailbox rights. A compromised runtime or its environment could access that tenant's mailbox data. Cached content and drafts depend on database and backup protection. Production needs managed keys, isolated egress, log review, retention, key rotation and restore exercises. No single development app should share a database login across unrelated businesses.

Only public DNS answers are admitted and connections use the pinned IP while preserving TLS server name and certificate verification. See [OWASP SSRF guidance](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html), [ImapFlow](https://imapflow.com/docs/api/imapflow-client/), [Nodemailer SMTP](https://nodemailer.com/smtp) and [MailParser](https://nodemailer.com/extras/mailparser). The MIME parser handles one capped source at a time. Incoming HTML is reduced to inert text. Remote images never load. One scanned TXT, JPEG, PNG or PDF may accompany a send. Forwarding quotes text and requires explicit file reattachment. Drafts are local text only. Search covers cached history. The client uses manual signature insertion. Domain profiles need operator approval even in advanced mode.

The first implementation uses one scheduled scan loop per configured business. Scale, fair scheduling under sustained backlog, large folder recovery, external server compatibility, certified antivirus behavior and fault injection during provider mutations still need operational testing. The provider cannot participate in database transactions. A permission change cannot recall work already submitted. Before rollback, close admission, drain workers, preserve the journal and key versions, reconcile pending sends and retain the additive tables. Do not roll keys back independently of encrypted rows. Preserve immutable images and obtain a separate operator release decision.

## Local verification

Using Node 22.23.1, pnpm 10.33.0, local PostgreSQL 18.3, Redis and Chromium, run from the dedicated worktree. The database script starts a disposable loopback cluster and deletes it on exit. The browser option also requires free loopback ports 55440 and 3006. Set ZOEMAIL_CHROMIUM to a local headless Chromium executable if Playwright's matching binary is unavailable.

```sh
pnpm install --filter @zoeskoul/zoemail... --offline --frozen-lockfile --ignore-scripts
pnpm --filter @zoeskoul/db exec prisma validate --schema prisma/schema.prisma
pnpm --filter @zoeskoul/db prisma:generate
pnpm --filter @zoeskoul/db build
pnpm --filter @zoeskoul/platform-server typecheck
pnpm --filter @zoeskoul/platform-auth typecheck
pnpm --filter @zoeskoul/accounts typecheck
pnpm --filter @zoeskoul/zoemail typecheck
pnpm exec vitest run packages/platform-server/src/mail/contracts.test.ts packages/platform-server/src/mail/exchange.test.ts
ZOEMAIL_BROWSER=1 bash packages/platform-server/scripts/zoemail/test-postgres.sh
```

- Frozen install, Prisma validation, generation, DB build and four type checks passed. The six groups from [V1A](v1a-review.md) passed again with 84 Accounts, 51 Payment, 165 shared, 47 builder, 83 preparation and 91 generation and publication tests, totaling 521.
- The contract and exchange run passed 40 tests. The disposable rehearsal passed 194/194 checksums, zero schema drift, a clean repeat deployment, repeat role application, unchanged Payment preflight, one business administration test and 11 restricted runtime tests. Separate SQL checks covered outbox isolation and stale revocation.
- 34 app tests passed in the database phase. ImapFlow, Nodemailer and MailParser ran against local protocol servers with a test certificate and a test-only endpoint resolver. Tests covered ports 993 and 465, authentication after STARTTLS on 587, multiple mailboxes, seen and unseen flags, polling after DB reconnect, UIDVALIDITY reset, the IDLE timeout, Trash and restore, MIME text, file scanning with a simulated Unix socket, reply headers, BCC privacy, duplicate requests, uncertain acceptance, Sent matching and disconnect. DNS and private address rejection were tested separately. No real scanner or external message delivery was exercised.
- One additional Chromium test ran separately after the database phase. It used the real ZoeMail start, exchange, session, list and logout paths with private Redis and PostgreSQL, synthetic central ticket issuance and intercepted logout continuation. Reload retained the session and an old browser was denied after logout. Live OAuth and external IdP logout remain unverified. Two additional view checks at 1360 and 390 pixels hit the real anonymous API, then intercepted signed-in mail responses for connect, read, reply all, connection health and expiry.
- Testing exposed a retained BCC header during raw serialization, a blank HTML-only message, an incorrect IMAP root listing in the fixture and a browser form origin failure. The final suite includes coverage for these paths.

## Next gate

Run the authorized [Network Solutions checklist](network-solutions-acceptance.md) before marking scenario A accepted. Confirm actual provider folder semantics, incoming mail, external delivery, Sent filing, scanner, worker process restart and safe disconnection. V1C needs a revocable project capability and transactional inquiry path with durable event processing. Preserve the separate V1D–F design, marketing and automation work and the full V1G release checks.
