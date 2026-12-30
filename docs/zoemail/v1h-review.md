# V1H · Verify isolated mail integrations and harden delivery boundaries

Local evidence covers the generated inquiry page, native mailbox fixtures, passive Listmonk, restricted PostgreSQL, Redis exchange, Studio and real ClamAV. Production remains blocked.

## Reuse audit

- The existing business policy and grant ledger remain the admission authority. Commands, applicationMail, projectContact, reviewProposal, campaignScope, the durable delivery journal, mailbox fences, credential vault and worker lanes remain shared by interactive and background flows. No separate account, permission, billing, workflow or send engine was introduced.
- Extended the canonical hostname parser, media lookup, Studio, AI bridge, sender recheck, Postal adapter and attachment scanner. The three-argument media lookup delegates to one ready-state query. Preview, approval and final delivery reuse the same publication check. Gateway operation IDs now include user, project, purpose and request. The Studio canvas uses operator-approved image hosts while received messages retain the data-only sandbox.
- New responsibilities are limited to a readiness route using the existing Accounts store and tenant, one additive SQL migration preserving the previous signature, one real scanner test, the contact HTML test input, a credential-isolated launcher over the existing fixtures, and a private Postal compose model with a lifecycle script. None replaces a platform service. Removed the disconnected form ID setup in the full path by passing the ZoeBuild agent result to the browser and form command. Native and trusted-ingress event authentication converge on a single receipt and suppression path.
- Cross-product review covered shared mail and customer-domain APIs, central auth, payment grants, project ownership, runtime authorization, media, storage and the existing model transport. The mail-specific editor continues to use GrapesJS and MJML. No ZoeCommerce, MasygLink, learning, runner deployment or production payment configuration was changed.

## Verification and implementation audit

Started at clean 9d55c4af8. Compared 109 changed files against 2b6f79566, reviewed V1A through V1G records and followed the admission, database, UI and recovery paths. Original checkpoints remain intact.

| Checkpoint | Implementation and evidence | Remaining boundary |
| --- | --- | --- |
| A · 1ff9e9210 | Contact normalization, canonical consent evidence, denial of changed replays, concurrent withdrawal, suppression and outbox permissions via real PostgreSQL | No commercial grants |
| A.1 · 0e2950a18 | Central issue, return, epoch, business grants, scoped logout and stale browser rejection | OAuth result is synthetic |
| B · e57252b8e | TLS IMAP, SMTP, STARTTLS, auth failure, IDLE, UID history, flags, Sent evidence and credential removal | [Network Solutions](network-solutions-acceptance.md) requires authorization |
| C · ee793802d | Native website commands, SDK, project binding, controlled Reply-To, durable retry, attachment and inquiry visibility | Browser routes simulate the preview transport. Real hosted delivery remains open |
| D · 0459ccf18 | Editable MJML, subject and preheader preservation, untrusted output denial, manual and AI edits, immutable hash and revision, visual editor and responsive previews | [Gateway](studio-acceptance.md) currently refuses pricing. Test output was scripted |
| E · 4c83615c7 | Consent import, sender lookup, passive projections, channel and key isolation, authenticated bounce and replay | DNS answers simulated. [Postal](postal-acceptance.md) checked offline |
| F · edfc3840d | Frozen selection and approvals, cancellation, stale input refusal, simultaneous schedulers, late withdrawals and uncertainty handling | No public marketing or live recipient analytics |
| G · 9d55c4af8 | Real passive API, recovered worker after SIGKILL, delivery journal restored, signed event replay, tenant isolation and browser session expiry | Full live browser-to-provider sequence pending |

The prior real service gaps are explicit. No additional application was found necessary for recovery, consent, administration or orchestration. Production paths are intentionally disabled. The interactive proposal review still requires a person to select a mailbox and confirm. External project proposals use the existing JSON handoff. Hosted callback reachability, provider credentials, production-capable origin configuration and a live end-to-end audit are release gates. The signing test uses an ephemeral RSA pair, not a Postal service key. Real clamd and simulated scanner protocol tests are separate. Detection denies release, with no new quarantine store.

## Controlled measurements

One local run on the shared development Mac. Times are batch wall milliseconds, CPU milliseconds of the Vitest worker including concurrent work, and sampled resident MiB. They are not percentiles, sustained throughput or server-wide peaks.

| Work | Wall | CPU | RSS |
| --- | ---: | ---: | ---: |
| Inquiry replay | 13 | 8 | 292 |
| Two MJML previews | 74 | 78 | 267 |
| Eight form requests, six admitted and two limited after six earlier requests | 372 | 179 | 263 |
| Two subscriber projections, list and passive draft | 224 | 90 | 283 |
| Two competing schedulers | 66 | 91 | 285 |
| Six identical signed callbacks, one receipt | 60 | 87 | 290 |
| Two simultaneous send attempts sharing a key, one SMTP acceptance | 70 | 50 | 247 |
| Two mailbox syncs in parallel | 185 | 177 | 253 |

Two clamd starts took 30,633 and 26,660 ms, with three concurrent clean scans in 73 and 50 ms. Resident samples were 967,884 and 986,896 KiB. CPU samples were 53.5% and 68.2% with accumulated process times of 26.56 and 25.12 seconds. Clean, EICAR, oversize, scanner unavailable, stall and restart passed. The application uses a fixed deadline and distinguishes scanner failure from a detected file. Peak sampled test DB client connections excluding the probe were 9. Database size was 21,214,911 bytes including platform schema, mail relations 1,179,648 bytes. PostgreSQL 18.3, 199 verified migrations, schema diff, repeat deploy, repeat roles, unchanged payment preflight, outbox isolation, revocation and journal dump/restore passed. The dump is synthetic and the explicit comparison covers delivery IDs, tenants, state, attempts and provider IDs.

The full launcher exited zero in 186.72 seconds with 192.98 user and 41.70 system CPU seconds. macOS time reported a maximum resident set of 1,612,054,528 bytes, not a sum of concurrently running services. The passive processes sampled 41,124 and 40,924 KiB and each isolated database started at 9,770,687 bytes. An earlier browser reload coincided with a configuration change and failed. Another earlier run re-read an edited shell script. The final uninterrupted run passed after the edits stopped.

## Test record

40 shared mail assertions, 1 administration test, 11 restricted mail database tests, 40 application tests and 1 separate Accounts browser test. Desktop 1360 and mobile 390 checks cover anonymous refusal, connection UI, read, reply-all and expiry. The generated page is produced through the real ZoeBuild agent loop with deterministic responses. Chromium submits first. The bridge calls the real SDK, preview gateway, application route and database with a controlled request hop. The test checks spam, duplicate identity, authority revocation, scope, failed delivery and recovery. A scripted model response does not verify provider billing.

Shared regressions passed in groups of 84 Accounts, 51 Payment, 165 platform, 47 ZoeBuild worker, runtime and related boundaries, 83 project and media, 91 durable execution, plus 106 ZoeBuild agent/activity checks, 97 metering and pricing tests and 11 media checks. The separate guarded managed-binary rehearsal passed all 48 tests with real PostgreSQL and simulated R2. Groups overlap and should not be summed as unique coverage. The opt-in live pricing preflight returned AI_BILLING_REVIEW_PRICE_VERSION_MISMATCH. No billable AI call was made. Type checks passed for the application, ZoeBuild, Accounts, platform-auth and platform-server. See [reproduction](acceptance.md).

## Integration and release

The original V20 worktree is excluded. Review shared schema order, bootstrap checksums, grants, product exports, dependencies and gateway drift against verified main before integration. No commercial allowances or production startup are authorized. Keep the local gate closed on release, drain workers before rollback and retain additive data, accepted receipts, keys and immutable image digests. Review pinned dependency notices before distribution. Use the [acceptance guide](acceptance.md) for the isolated procedures and remaining gates.

## File inventory

Includes this report and the architecture, roadmap and decision records.

```
apps/zoebuild/src/app/api/zoemail/route.ts
apps/zoebuild/src/lib/build/zoeMailAgent.test.ts
apps/zoemail/next.config.ts
apps/zoemail/src/app/MessageFrame.tsx
apps/zoemail/src/app/Studio.tsx
apps/zoemail/src/app/api/events/route.ts
apps/zoemail/src/app/api/health/route.ts
apps/zoemail/src/campaign.ts
apps/zoemail/src/delivery.ts
apps/zoemail/src/engines.ts
apps/zoemail/src/provider.ts
apps/zoemail/src/senders.ts
apps/zoemail/src/studio.ts
apps/zoemail/tests/accounts.test.ts
apps/zoemail/tests/clamd.test.ts
apps/zoemail/tests/contact.html
apps/zoemail/tests/marketing.test.ts
apps/zoemail/tests/protocol.test.ts
docs/zoemail/acceptance.md
docs/zoemail/network-solutions-acceptance.md
docs/zoemail/postal-acceptance.md
docs/zoemail/studio-acceptance.md
packages/app-config/src/customerHostname.ts
packages/db/prisma/migrations/20261229190000_zoemail_media_ready/migration.sql
packages/db/scripts/bootstrap-fresh-database.md
packages/db/scripts/bootstrap-fresh-database.py
packages/platform-server/scripts/zoemail/acceptance.sh
packages/platform-server/scripts/zoemail/fixtures.sql
packages/platform-server/scripts/zoemail/postal-local.sh
packages/platform-server/scripts/zoemail/postal.compose.yml
packages/platform-server/scripts/zoemail/roles.sql
packages/platform-server/scripts/zoemail/test-postgres.sh
```
