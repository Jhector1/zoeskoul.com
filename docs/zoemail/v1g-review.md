# V1G · Verify recovery, passive projections and reviewed agent actions

Local verification covered the contact SDK, mailbox, reviewed AI proposals, visual editing, passive Listmonk, worker restart, controlled HTTP delivery, feedback, isolation and restore. Operator acceptance is open. The implementation is development-only.

## Reuse audit

- Extended ZoeBuild's existing project agent response schema, parser, activity and icon mappings. The opt-in mail_prepare tool returns a field-checked proposal. Its arguments never confer mailbox access or campaign approval. The new zoeMailAgent.test.ts isolates this operation from unrelated generation tests. No new runtime service or migration in G.
- The existing mail SDK defines the proposal fields once. Workspace reviews imported and metered proposals and uses the same action dispatcher as manual users. Mailbox profiles can be proposed. Credentials stay in Connections. Form proposals reserve a public UUID for generated source. A user still binds the inbox and confirms the configuration. The browser and private SDK use the existing application gateway.
- The metered ZoeBuild transport owns model admission and accounting. Studio shares the project media lookup between the picker and the model request. The project title, explicit prompt, prior design and approved media are available for branding. The mail service never mints an object-store link or owns image generation. Upload, generation, replacement, optimization and media release remain in ZoeBuild.
- Administration and admission now call the same contact, mailbox, storage and channel usage readers. Those aggregate queries replace repeated counter definitions. Workspace shows actual rights and distinguishes a configured scanner from a successful scan. The attachment button reports pending, clean, rejected or unavailable for the attempted transfer.
- The worker, Listmonk adapter and authenticated Postal adapter extend the existing projection and journal. Per-process admission now uses one bounded wrapper for independent scan, sync, correspondence, studio, DNS and webhook limits. Lease checks, product allowances and tenant locking stay authoritative. Late trusted feedback can resolve one uncertain recipient by its exact submission tag, tenant and recipient. No substitution by subject or timestamp.
- The disposable database and provider fixtures extend the existing verification scripts. No duplicate scheduler, marketing authority, account store, security email path, payment engine, AI billing or editor document. The previous C–F reports give the module-level rationale, dependency licenses, schema changes and inventories. This record supersedes earlier deferrals where subsequent tests are listed below.

## Reproduction

From the isolated root use Node 22.23.1, the pinned pnpm workspace, PostgreSQL 18.3 tools, OpenSSL, Python 3, Redis, Playwright 1.59.1 and the local Chromium runtime. Verify the Listmonk 6.2.0 archive against the [V1E digest](v1e-review.md) before unpacking. No engine binary belongs in Git. With LISTMONK_BIN and ZOEMAIL_CHROMIUM pointing to local executables, run the following against unused loopback ports.

```sh
ZOEMAIL_BROWSER=1 ZOEMAIL_WITH_STACK=1 bash packages/platform-server/scripts/zoemail/listmonk-local.sh
pnpm exec vitest run packages/platform-server/src/mail/contracts.test.ts packages/platform-server/src/mail/exchange.test.ts
pnpm --filter @zoeskoul/zoemail typecheck
pnpm --filter @zoeskoul/zoebuild typecheck
```

The script creates only disposable databases and random local credentials. Dedicated ports are 55439–55441, 15541–15542 and 3006. The helper provisions an API user in each temporary engine using its own seeded admin session. These test privileges are unsuitable outside a disposable fixture. The [API authentication model](https://listmonk.app/docs/apis/apis/) requires a distinct user token. Keep the passive binaries isolated and review AGPL source distribution and notices. No new runtime dependencies are introduced. Studio uses MJML 4.18.0, GrapesJS 0.23.9 and grapesjs-mjml 1.0.8. No Postal binary or ClamAV engine is included. In the last fixture run the idle passive processes measured 40,784 and 40,436 KiB RSS. The two empty databases each measured 9,770,687 bytes. Memory and connection costs scale with active instances. Provision them on demand. This baseline cannot predict peak usage.

## Executed checks

The integrated sequence passed 198/198 checksums, canonical names, repeat deploy, no schema difference, repeatable role grants and unchanged Payment preflight. A PostgreSQL custom-format dump restored successfully to a second database and the ordered delivery journal matched for tenant, ID, status, attempts and external reference. This checks durable receipt preservation, leaving full disaster recovery, retained keys and external engine restoration for operations.

| Scenario | Evidence and limits |
| --- | --- |
| A | Controlled TLS IMAP, TLS SMTP and STARTTLS, MIME sanitization, plain fallback, CID release after a scan, refusal on failed scan, bounded history, UIDVALIDITY changes, flags, movement, provider draft retry without duplication, BCC denial, local draft, SMTP reply with attachment, lost response and Sent reconciliation, disconnect. An earlier provider draft blocks replacement until resolved. |
| B | SDK and preview bridge, explicit grant recheck and rejection, private notification guard, templating and duplicate replay for bookings, appointments, receipts, registrations and notifications. The internal HTTP hop and scope were substituted in process. Canonical persistence, permission checks and recovery ran against PostgreSQL. The browser read a stored inquiry. Reply composition and SMTP replies were tested separately. |
| C | Deterministic model output for Juniper Studio, compiled MJML, manual revision, stable artifact, controlled test delivery and verified CSV import. The browser edited GrapesJS text, verified MJML and saved it. Desktop and mobile simulation used the server compiler. The worker ran without a browser and handed one personalized message to a loopback HTTP receiver. The receiver implements the Postal contract and never relays. The tests run as linked component scenarios. A live AI conversation remains unverified. |
| D | Injected database unavailability before registration, two simultaneous registration attempts, pause, resume, cancellation, mixed successful and failed recipients, forced process termination after queueing, fresh worker startup and graceful drain. Tested stale approval after withdrawal, post-approval scheduling, withdrawal during another handoff, duplicate feedback, invalid signature, lost response without resubmission, later correlated acceptance and hard bounce. |
| E | Separate business principals, logins and RLS checks across mailboxes, letters, attachments, actions, contacts, forms, inquiries, campaigns, designs, deliveries, projections, senders, memberships and suppression. Database cross-connect denied both ways. Separate engine sessions and API tokens, cross-instance API request rejected. Anonymous dashboard API returned 403. One list, two subscribers and a draft created once across two projection runs. An in-flight withdrawal reached the passive blocklist, verified by readback. The next pass found no outstanding work. |
| F | Existing regression selection passed 521 tests. Accounts 84, Payments 51, platform authority, billing, permissions, project access, R2, media and security mail 165, generation, preview, domains and hosting 47, preparation, media variants and multipart 83, durable handoff, generation mail, publication and recovery 91. Additional agent, activity, database, Shopify and icon selection passed 106, including the new proposal test. |

The mail total is 92 tests across 40 contracts and exchange, one business administration, 11 restricted database, 39 application and one separately enabled Accounts browser test. Playwright also passed 1360 and 390 pixel mailbox flows. The anonymous request is real and the latter two signed-in views use routed responses. The separate signed-in test uses the real app and Redis with a synthetic central identity. It confirmed an audience proposal through the Assistant review dialog and read the administration counters. TypeScript passed for ZoeMail, ZoeBuild, Accounts, platform-auth and platform-server. Production builds were excluded by branch policy.

## Operation and recovery

Use isolated supervised workers with a tenant-bound database login. The default lane synchronizes accounts. Separate transactional and marketing processes take one due delivery per tick. DNS has a separate lane. Use projection with ZOEMAIL_REVIEW_ID for one passive campaign review. Without a review ID that lane propagates withdrawals. Listmonk has no scheduling or delivery authority. Its review body escapes template braces so an author cannot submit engine directives. Confirm provider IDs before reconciling interrupted projection creates. Never execute a Listmonk review draft. Subscriber visibility can lag local suppression.

Backpressure is per process. Limits are four syncs, three correspondence submissions, three scans, two Studio operations, two DNS checks and eight webhooks. They are safety ceilings independent of purchased capacity. Local business send limits use a rolling 24 hour count. Load-test with representative MIME, quota exhaustion, DNS timeouts and worker replicas before sizing infrastructure. Never count a provider acceptance as inbox placement or a remote image load as a human read. In-flight requests can outlast cancellation. Preserve uncertain entries for authoritative evidence. Confirm that a held sender has current authority and fresh DNS before revising a campaign.

## Operator gates

1. Follow the [Network Solutions checklist](network-solutions-acceptance.md) with a dedicated approved account. Verify TLS hostnames, saved drafts, UIDPLUS capabilities, folder semantics, revocation and message retention. Leave existing MX unchanged.
2. Use the real Accounts exchange in two isolated browser contexts. Check one-use handoff, reload, logout everywhere, business removal, revocation and project transfer. Reject cross-product tickets.
3. Provision an isolated non-relaying Postal instance and a trusted ingress. Authenticate provider events before signing the tenant envelope, check channel keys, sender identity, reply routing, observed message IDs, delayed events, complaints and bounces. Rehearse only with allowlisted recipients. Review IP ownership, reputation, abuse controls and HTTPS unsubscribe origin before any wider approval.
4. Start isolated clamd with current signatures, socket permissions, resource limits and no outbound access beyond approved updates. Verify clean, standard test signature, malformed, oversize, stale-signature and unavailable cases. The local protocol double cannot establish malware detection quality.
5. For each approved marketing tenant, provision separate passive engine, database, restricted API user, backup and network boundary. Deny dashboard access from customer networks. Recheck cross-tenant API credentials, projected withdrawals and restore. Never enable independent delivery without proving per-recipient suppression at the final handoff.
6. Ask the domain owner to review existing records and a dedicated sending subdomain. Verify the ownership challenge, SPF, DKIM, DMARC and return path with approved DNS reads. Preserve all existing records and check negative and stale DNS states. The tests used supplied answers.
7. Gmail and Microsoft OAuth remain unsupported. Separate implementation, provider registration, minimum scopes, token rotation, revocation and negative cross-account checks must precede availability.
8. Payments owners must approve commercial resource units and windows before provisioning. Confirm grant expiry and concurrent usage. Metered text and image calls need separately approved access and settlement checks. No paid AI generation, managed customer R2 upload or real provider delivery was exercised.
9. Before integration, reconcile V20 changes against verified main. The examined main revision 1a99432ef differed from the branch base by Payment edge compose only. Recheck shared exports, agent schema, relation permissions, lockfile and migration sequence. Drain workers, snapshot data and keys, preserve exact digests, rehearse rollback and require explicit owner release authorization.

## Remaining product limitations

The project agent hands off proposal JSON for human review. It cannot read private correspondence, grant itself access or approve a campaign. Visual email editing supports the restricted MJML vocabulary. No guarantee of identical Gmail, Outlook or Apple Mail rendering. Media insertion requires explicitly published assets and preview images are restricted by the sandbox. Segments use audience membership and substring filters. The current delivery policy favors quarantine over speculative retries. Production provisioning, hosted ingress, unattended OAuth, automated paid generation, sender reputation and complete production-scale acceptance remain open.

## Integration and release

The original V20 worktree is excluded. Review shared schema order, bootstrap checksums, grants, product exports, dependencies and gateway drift against verified main before integration. No commercial allowances or production startup are authorized. Keep the local gate closed on release, drain workers before rollback and retain additive data, accepted receipts, keys and immutable image digests. Review pinned dependency notices before distribution. The [V1G runbook](v1g-review.md) records cumulative checks and remaining live gates.

## File inventory

Includes this report and the architecture, roadmap and decision records.

```
apps/zoebuild/src/app/[locale]/projects/[buildProjectId]/zoeActivityIcon.ts
apps/zoebuild/src/app/api/zoemail/route.ts
apps/zoebuild/src/lib/build/zoeChatActivity.ts
apps/zoebuild/src/lib/build/zoeMailAgent.test.ts
apps/zoebuild/src/lib/build/zoeProjectAgentLoop.ts
apps/zoemail/src/app/Studio.tsx
apps/zoemail/src/app/Workspace.tsx
apps/zoemail/src/app/api/events/route.ts
apps/zoemail/src/app/api/mail/route.ts
apps/zoemail/src/app/page.tsx
apps/zoemail/src/applications.ts
apps/zoemail/src/campaign.ts
apps/zoemail/src/commands.ts
apps/zoemail/src/delivery.ts
apps/zoemail/src/engines.ts
apps/zoemail/src/projection.ts
apps/zoemail/src/provider.ts
apps/zoemail/src/senders.ts
apps/zoemail/src/store.ts
apps/zoemail/src/studio.ts
apps/zoemail/src/sync.ts
apps/zoemail/src/worker.ts
apps/zoemail/tests/accounts.test.ts
apps/zoemail/tests/fixture.ts
apps/zoemail/tests/marketing.test.ts
apps/zoemail/tests/protocol.test.ts
apps/zoemail/tests/security.test.ts
docs/zoemail/roadmap.md
packages/platform-server/scripts/zoemail/listmonk-local.sh
packages/platform-server/scripts/zoemail/test-postgres.sh
packages/platform-server/src/access/business.postgres.test.ts
packages/platform-server/src/mail/operations.ts
packages/platform-server/src/mail/sdk.ts
```
