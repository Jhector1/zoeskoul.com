# V1E · Add consent administration, verified senders and passive delivery adapters

Marketing uses existing contact evidence, explicit suppression and controlled delivery projections. DNS and provider execution are disabled unless the local operator configures them.

## Reuse audit

Generalized customerHostnamePolicy into app-config with the original ZoeBuild export and defaults intact. Sending URL extraction adds IDNA without widening the builder contract. Marketing and its native controls call V1A projectContact for subscribers, history, suppression, preferences and bounded evidence imports. Both CSV packages are MIT (csv-parse 7.0.3 and csv-stringify 6.9.0). One hundred records per page or import. ZOEMAIL_OPT_INS holds operator-approved SHA-256 digests of the JSON array [tenant,project,audience,purpose,normalized email,evidence reference]. A bare CSV is insufficient. No separate contact model or consent evaluation.

The sender module and MailSender add challenges and scheduled checks because website ownership alone conveys no right to send. Exact reviewed TXT and CNAME profiles include a separate sender address, SPF, DKIM, DMARC and return path. No DNS writes. Use ZOEMAIL_LANE=dns with ZOEMAIL_DNS_READ=1 only in an approved environment. Registration requires an explicit mail.domain grant.

MailProjection stores IDs and recovery fences, while projection.ts implements [list, subscriber](https://listmonk.app/docs/apis/subscribers/) and [draft campaign projection](https://listmonk.app/docs/apis/campaigns/). The [API user](https://listmonk.app/docs/apis/apis/) needs separate credentials. Deploy only a reviewed passive instance on demand with an isolated DB login per business. A pending create requires identity reconciliation. External lists can lag withdrawals. No Listmonk send, test or schedule start is permitted because that would bypass final suppression. Native tests and scheduling use the canonical queue. The [AGPL license](https://github.com/knadh/listmonk/blob/master/LICENSE) requires license and corresponding source review before distribution or network access to modified versions.

engines.ts owns a loopback-only [Postal API](https://docs.postalserver.io/developer/api/) transport and [event mapping](https://docs.postalserver.io/developer/webhooks/). HMAC verification covers the ingress tenant, millisecond timestamp and raw body. The operator must verify Postal at ingress and sign that envelope. Replay keys use MailEvent. Permanent failures and complaints reuse suppression. Click and open ingestion requires explicit tracking configuration. No native external webhook, live DNS, IP reputation or outbound acceptance has passed. Confirm the deployed Postal version and license before use. Marketing never calls connected SMTP.

## Executed

Migration 20261229170000_zoemail_marketing passed 197/197 checksums, schema diff, 1 admin, 11 restricted and 34 app tests with the expanded consent scenario. The original absence assertion was updated for 40 explicit marketing units while retaining separate tests of absent marketing and automation grants. Standalone unit run passed 34 with four integration cases deferred to their fixtures. ZoeMail typecheck passed and 16 existing domain tests passed.

Verified upstream Listmonk 6.2.0 darwin amd64 archive digest e74d487d0a0b231b58eb9cccd55a62bf31047f3838ddfb8c4ca0872ec6a675d4. Run LISTMONK_BIN with packages/platform-server/scripts/zoemail/listmonk-local.sh. Two passive processes started with repeated idempotent install and distinct roles. Measured 40,528 and 40,404 KiB RSS and 9,770,687 bytes per empty database. Both database cross-connect grants were denied. Anonymous and ordinary administrator credentials returned HTTP 403. Authenticated API-user projection still requires verification. These are cold samples, not throughput or peak bounds. Allocate on demand and measure actual load before capacity planning.

## Integration and release

The original V20 worktree is excluded. Review shared schema order, bootstrap checksums, grants, product exports, dependencies and gateway drift against verified main before integration. No commercial allowances or production startup are authorized. Keep the local gate closed on release, drain workers before rollback and retain additive data, accepted receipts, keys and immutable image digests. Review pinned dependency notices before distribution. The [V1G runbook](v1g-review.md) records cumulative checks and remaining live gates.

## File inventory

Includes this report and the architecture, roadmap and decision records.

```
apps/zoebuild/src/lib/build/customerHostnamePolicy.ts
apps/zoemail/package.json
apps/zoemail/src/app/Marketing.tsx
apps/zoemail/src/app/Workspace.tsx
apps/zoemail/src/app/api/events/route.ts
apps/zoemail/src/commands.ts
apps/zoemail/src/delivery.ts
apps/zoemail/src/engines.ts
apps/zoemail/src/marketing.ts
apps/zoemail/src/projection.ts
apps/zoemail/src/senders.ts
apps/zoemail/src/worker.ts
apps/zoemail/tests/marketing.test.ts
apps/zoemail/tests/protocol.test.ts
packages/app-config/package.json
packages/app-config/src/customerHostname.ts
packages/db/prisma/migrations/20261229170000_zoemail_marketing/migration.sql
packages/db/prisma/schema.prisma
packages/db/scripts/bootstrap-fresh-database.md
packages/db/scripts/bootstrap-fresh-database.py
packages/platform-server/scripts/zoemail/listmonk-local.sh
packages/platform-server/scripts/zoemail/roles.sql
packages/platform-server/src/access/business.postgres.test.ts
packages/platform-server/src/mail/postgres.test.ts
pnpm-lock.yaml
```
