# V1C · Extend native mail and project inquiries

Website submissions use a bound project and verified mailbox, with a committed inquiry and a transactional delivery checkpoint in one V1A transaction. The provider remains independent of persistence.

## Reuse audit

Reused durable preview grants, private runner authorization, V1A capture and outbox, canonical membership and resource checks, V1B attachment validation, scanner, session, composer and sync. Generalized the existing commerce request reader and tenant lock and removed their duplicate loops. The new server composition checks the actual project owner and registered business resource before dispatch. Browser SDK and private bridge have no provider secrets.

Applications and the SDK define the missing form contract. MailForm stores the configuration, MailInquiry the visitor content and MailDelivery a consumer checkpoint tied to MailEvent. The delivery module owns the handoff fence and explicit refusal retries. Workspace hosts project controls. Input and MessageFrame factor shared validation and preview behavior out of commands and page. Render extends the MailParser pipeline. The scanner configuration limits a dedicated Unix socket. No separate subscriber, notification identity or consent store exists.

## Verification and restrictions

Migration 20261229150000_zoemail_applications adds the three records, private MIME bytes, history and draft mirror fields. Prisma validation, client generation, build and 195/195 fresh migration checks passed. The PostgreSQL script passed 1 admin, 11 restricted and 34 mail tests. Scenario B used an approved form, simulated refusal and recovery, duplicate and conflicting requests, cross-tenant denial, Reply-To assertion and revocation. The SDK targets the authenticated native preview endpoint. Configure distinct ZOEMAIL_GATEWAY_SECRET values per environment, shared only by the trusted ZoeBuild gateway and local ZoeMail. The private notification path also needs a fresh durable grant. Live hosted ingress stays closed. The existing Accounts and security email paths are unchanged.

MailParser 3.15.17, ImapFlow 2.15.3, Nodemailer 11.4.1 and sanitize-html 2.19.0 (MIT) are pinned. MIME is retained privately within the bounded window. HTML is sanitized and sandboxed. Opt-in images require approved ZOEMAIL_IMAGE_HOSTS, pinned HTTPS and scanner approval. Provider filing is explicit for saved non-BCC drafts with UIDPLUS and a Drafts folder. An older provider copy blocks replacement. History expands by 50 up to the grant or 500 per folder. Project submissions are limited to 12 per minute. File access rescans. The local scanner is a deterministic fixture. See [ClamAV installation guidance](https://docs.clamav.net/manual/Installing/Docker.html) before allocating dedicated scanner memory. Unavailable scans block release. Full hosted grant, live scanner, provider filing and mailbox acceptance require separate testing.

ZoeMail and platform-server typechecks passed. The ZoeBuild gateway suite passed 11 tests. The full builder check is recorded in the final report.

## Integration and release

The original V20 worktree is excluded. Review shared schema order, bootstrap checksums, grants, product exports, dependencies and gateway drift against verified main before integration. No commercial allowances or production startup are authorized. Keep the local gate closed on release, drain workers before rollback and retain additive data, accepted receipts, keys and immutable image digests. Review pinned dependency notices before distribution. The [V1G runbook](v1g-review.md) records cumulative checks and remaining live gates.

## File inventory

Includes this report and the architecture, roadmap and decision records.

```
apps/zoebuild/src/lib/build/applicationMail.ts
apps/zoebuild/src/lib/build/privateRunnerAuthority.ts
apps/zoebuild/src/lib/build/reactPreviewApplicationGateway.ts
apps/zoebuild/src/lib/commerce/readBoundedRequestBody.ts
apps/zoemail/clamd.conf
apps/zoemail/package.json
apps/zoemail/src/app/MessageFrame.tsx
apps/zoemail/src/app/Workspace.tsx
apps/zoemail/src/app/api/application/route.ts
apps/zoemail/src/app/api/mail/route.ts
apps/zoemail/src/app/dialogs.tsx
apps/zoemail/src/app/mail.css
apps/zoemail/src/app/page.tsx
apps/zoemail/src/applications.ts
apps/zoemail/src/commands.ts
apps/zoemail/src/delivery.ts
apps/zoemail/src/input.ts
apps/zoemail/src/network.ts
apps/zoemail/src/provider.ts
apps/zoemail/src/render.ts
apps/zoemail/src/store.ts
apps/zoemail/src/sync.ts
apps/zoemail/tests/protocol.test.ts
packages/db/prisma/migrations/20261229150000_zoemail_applications/migration.sql
packages/db/prisma/schema.prisma
packages/db/scripts/bootstrap-fresh-database.md
packages/db/scripts/bootstrap-fresh-database.py
packages/platform-server/package.json
packages/platform-server/scripts/zoemail/roles.sql
packages/platform-server/src/access/business.postgres.test.ts
packages/platform-server/src/mail/operations.ts
packages/platform-server/src/mail/policy.ts
packages/platform-server/src/mail/sdk.ts
packages/platform-server/src/server/readBoundedRequestBody.ts
pnpm-lock.yaml
```
