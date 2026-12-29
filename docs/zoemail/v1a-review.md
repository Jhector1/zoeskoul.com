# V1A · Engineering review

## What works

Development and tests can invoke a single server operation through @zoeskoul/platform-server/mail/operations. There is no HTTP entry point. Inputs from the request are restricted to the fields below. The trusted caller selects the tenant-specific client and supplies a per-request authorizer. The authorizer must authenticate the caller, derive the source, authorize the exact normalized command for the project and return only the verified principal, limited policy, expiry and evidence. The service checks the Accounts session proof against the live owner epoch in PostgreSQL. It refuses a mismatched project, archived project, transferred project, revoked proof, missing business or disabled binding.

| Operation | Version 1 request in addition to operation, version, requestKey and purpose | Effect |
| --- | --- | --- |
| mail.contacts.capture | email and optional audienceId | Deduplicates the business address. An approved link is optional. Enrollment requires independent proof for this business, project, address, purpose and audience. |
| mail.audiences.create | name | Owner or owner-authorized AI creates a named audience and receives an audienceId. |
| mail.subscriptions.unsubscribe | email with purpose marketing | Blocks future marketing, removes all current memberships, retains evidence and commercial links. No paid allowance needed. |
| mail.suppressions.blockTransactional | email with purpose transactional | Adds an independent transactional block. |

All mutations return a version and opaque eventId. Replays require fresh authorization and the same normalized input, actor, evidence and link. A changed payload under the same business, project, source and key conflicts. A replay of an enrollment after withdrawal returns the old receipt without restoring membership. A receipt proves local commit only. No send path exists. Use opaque authorization, evidence and idempotency references without personal information or secrets.

The source vocabulary covers newsletter, contact form, generated application, checkout, store registration, customer account, CSV, manual, AI and integration. Tests inject server decisions for these ten source types. No production adapter or import pipeline is connected. Never turn untrusted request fields into a grant. Link verification belongs to an authenticated source adapter. The captured address is lowercased after validation and trimming. Plus tags and dots are preserved. Non-ASCII or quoted mailbox syntax requires a separate normalization review. There is no re-subscribe override.

## Persistence and security

An additive Prisma migration creates nine mail models. MailTenant and MailProject bind the authorized business, login and projects. MailContact, MailContactLink, MailAudience, MailConsent, MailMembership and MailSuppression hold communication records. MailEvent is the append-only receipt and outbox. Its foreign keys include the tenant. Existing user, financial, commercial and learning records are unchanged. No migration provisions a login, secret, enabled business, product entitlement or service. The guarded migration manifest changes only for this file and count.

Use distinct non-owner, non-superuser, non-BYPASSRLS logins per business and workload, with no unrelated memberships or inherited grants. Never reuse a login across business bindings, including after deprovisioning. The provisioning authority alone manages bindings. Verify effective privileges before enabling any connection. The application role can mutate its own communication data. It is trusted server infrastructure and must never be issued to generated apps, AI, customers or support agents. The outbox role reads a column subset without addresses, fingerprints or actor evidence. Policies bind to session_user. The security-definer function explicitly checks that login, uses a fixed search path and locks only the matching authorization rows. See PostgreSQL guidance on [row security](https://www.postgresql.org/docs/17/ddl-rowsecurity.html) and [definer functions](https://www.postgresql.org/docs/17/sql-createfunction.html).

One transaction-scoped advisory lock per business serializes quota checks, contact mutation, consent and receipt creation at ReadCommitted. Capacity uses the existing resource growth function with finite server-provided totals. Subscribers count once across lists. Suppression-only identities are retained and count as contacts. Counting and single-business serialization need contention and cardinality benchmarks. No remote calls belong under that lock. A future outbox consumer must track processed event IDs durably, handle concurrent commits and recheck canonical state. UUIDs and timestamps alone do not establish commit order. No scheduler, provider or delivery admission was added.

## Files for review

- docs/zoemail/{architecture-v1,decisions,roadmap,v1a-review}.md record discovery, decisions, sequence and evidence.
- packages/db/prisma/schema.prisma and packages/db/prisma/migrations/20261229120000_zoemail_foundation/migration.sql define the additive models, indexes, row policies and limited authority lookup.
- packages/db/scripts/bootstrap-fresh-database.{py,md} carry the reviewed manifest and fresh bootstrap counts.
- packages/platform-server/package.json exposes the two subpaths. Its src/mail/{contracts,operations,contracts.test,postgres.test}.ts contain the registry, validation, mutations and tests.
- packages/platform-server/scripts/zoemail/{roles.sql,fixtures.sql,test-postgres.sh} contain role grants and the disposable rehearsal.

## Reproduction and evidence

The run used Node 22.23.1, pnpm 10.33.0, Prisma 7.8.0 and local PostgreSQL 18.3. Use a clean feature checkout with local toolchains and a free loopback port 55439. The script generates a new local credential, checks the cluster identity and uses a private socket for runtime tests. It stops and removes only its disposable cluster. No production database URL is needed.

```sh
pnpm install --offline --frozen-lockfile --ignore-scripts
export DATABASE_URL=postgresql://unused@127.0.0.1:1/zoemail_invalid
pnpm --filter @zoeskoul/db exec prisma validate
pnpm --filter @zoeskoul/db prisma:generate
pnpm --filter @zoeskoul/db build
pnpm --filter @zoeskoul/curriculum-runtime... run build
pnpm --filter @zoeskoul/platform-server typecheck
python3 packages/db/scripts/bootstrap-fresh-database.py --self-test
pnpm exec vitest run packages/platform-server/src/mail/contracts.test.ts
bash packages/platform-server/scripts/zoemail/test-postgres.sh
pnpm --filter @zoeskoul/accounts exec vitest run src/lib
pnpm --filter @zoeskoul/payment exec vitest run src/architecture.test.ts src/payment.test.ts src/platformRoute.test.ts
pnpm exec vitest run packages/platform-server/src/auth packages/platform-server/src/billing/productCatalog.test.ts packages/platform-server/src/billing/resourceCapacityPolicy.test.ts packages/platform-server/src/billing/platformResourceLedger.test.ts packages/build-application/src/access.test.ts packages/build-application/src/cloudflareR2ObjectStore.test.ts packages/build-application/src/projectMediaStorage.test.ts packages/permissions/src/index.test.ts apps/web/src/lib/email/welcomeEmail.test.ts
pnpm --filter @zoeskoul/zoebuild exec vitest run zoeGenerationWorkerLoop.test.ts reactPreviewApplicationGatewayRoute.test.ts hostedProductionRuntimeGrant.test.ts hostedPublicationArchitecture.test.ts customerHostnamePolicy.test.ts hostedCustomDomain.test.ts cloudflareR2MediaServer.test.ts
pnpm exec vitest run packages/build-preparation/src packages/build-application/src/cloudflareR2Multipart.test.ts packages/build-application/src/projectMediaVariants.test.ts packages/build-application/src/projectMediaOptimization.test.ts
pnpm --filter @zoeskoul/zoebuild exec vitest run zoeGenerationEmailJournal.test.ts zoeGenerationEmailPolicy.test.ts zoeGenerationSubmission.test.ts zoeGenerationHandoff.test.ts zoeDurableGenerationGrant.test.ts hostedPublicationExecutor.test.ts hostedPublicationRecovery.test.ts hostedRuntimeGrantSupervisor.test.ts hostedProductionRouteGrant.test.ts hostedRetainedReleaseAdmission.test.ts
```

The initial unguarded clean replay failed at the existing premature index rename in 20260724045456_production_hardeing. The canonical guarded bootstrap runs its dependency first and verifies the original files. No historical migration changed. A first fixture run reached Vitest before the integration file existed. The first server type check lacked prerequisite dist outputs. Building the transitive prerequisite graph resolved it. The additional regression command included an unmatched projectMediaOptimization.test.ts filter. Only projectMediaVariants, multipart and the ten preparation files contributed to that group.

| Final local check | Actual result |
| --- | --- |
| Prisma validation, generation, db build and platform-server type check | Passed |
| Fresh bootstrap self-test and isolated database | 192/192 migration checksums, no schema diff, no pending migrations on repeat |
| Role script twice and Payment preflight comparison across grants | Passed with unchanged synthetic billing fingerprints |
| Mail contracts | 38 passed |
| Mail PostgreSQL | 10 passed including concurrent last-slot admission, withdrawal racing enrollment, authorization, replay, evidence, rollback and isolation |
| Additional SQL assertions | Second tenant, outbox column and row restrictions, ownership transfer and binding revocation passed |
| Accounts, Payment, shared and ZoeBuild groups in command order | 84, 51, 165 and 47 passed |
| Additional preparation/media and generation/publication groups | 83 and 91 passed |

The final selection totals 569 Vitest tests across 51 files, including 521 existing regressions. These are focused tests plus a local database rehearsal. Full browser acceptance, production packaging, an upgrade of an existing database and production-major parity remain unverified.

## Remaining gates and recovery

No provider SDK was added. Neither mock-provider nor live Network Solutions, IMAP, SMTP, Listmonk or Postal verification was run. No frontend, generation tool, public capture endpoint, scheduled job or external send is active. No inbox, campaign, attachment or delivery scenario has passed. Before V1B can consume credentials, review the canonical Accounts product audience and handoff, business authority, Payment policy and provider vault ownership. Exact plan eligibility and limits require approval. Keep the Web and Accounts audiences separate. Review the threat model, dependency versions, license obligations, egress and live test authorization before provider acceptance.

Before integration, compare this base with the operator's latest accepted main and review any new Accounts, Payment, schema and manifest changes together. Rehearse the upgrade and restore with representative data on the supported PostgreSQL major. Run full acceptance, load and security tests. Only a verified clean main commit can produce release images. Bind immutable digests and protect current and previous rollback artifacts and in-flight dependencies. Production activation requires independent operator authorization.

For rollback keep entry points closed, drain work, revoke scoped access, disable bindings and retain the additive tables. Preserve contact and consent history, event IDs and backups. Never restore an older subscription state over later withdrawals. Use a reviewed forward repair and reconcile retained evidence before re-enabling any operation. The existing products have no dependency on mail.
## Follow-up

The original evidence above is historical. [V1A.1](v1a1-review.md) extends central product exchange, membership and bounded resources. The V1A test authorizer now rejects non-test use.
## Follow-up evidence

[The V1A.1 verification](v1a1-review.md) supersedes the original injected-decision and identity blockers for authorized development. The [V1B report](v1b-review.md) extends the same migration and permission rehearsal to connected business mail. Original V1A counts remain historical. The new work does not grant campaign delivery, change subscription logic or authorize a release.
