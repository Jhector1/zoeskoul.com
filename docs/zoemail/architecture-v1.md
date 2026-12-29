# ZoeMail V1 architecture and gap analysis

## Discovery at 2b6f79566

| Existing authority | Finding and integration boundary |
| --- | --- |
| packages/app-config/src/signupProduct.ts, apps/accounts, packages/platform-auth, platform-server/src/auth | ZoeMail already has callback-derived branding, welcome links and an allowlisted ZOESKOUL_MAIL_ORIGIN. No mail app, product JWT audience or mail exchange endpoint exists. accountsExchangeProtocol binds one-use tickets to Web. Preserve browser state binding, host cookies, origin and global logout. Use verified server identities and the shared absolute expiry and epoch validator. Never treat an epoch as a credential or reuse another audience's cookie on mail.zoeskoul.com. |
| packages/db/prisma/schema.prisma, apps/zoebuild/src/lib/build/currentBuildAccess.ts | BuildProject links to CodeProject.ownerId. CommerceStore links to BuildProject. LearningOrganization and imported payment references do not establish business membership. Use explicitly provisioned business scopes with owner-only access and exact project bindings. No implied staff, collaborator or support access. A general organization delegation contract remains open. |
| apps/payment, platform-server/src/billing and payment | Payment owns checkout, subscriptions, entitlements and fenced transitions. productCatalog covers learning and builder_ai. PlatformResourceKey covers storage, with no approved mail grants. Use resourceCapacityPolicy for growth in a locked transaction. Require central decisions with finite allowances. Do not map a Builder tier to mail access or mutate Stripe, resource enums or V20 policies here. |
| platform-server/src/email, ZoeBuildGenerationEmail | Brevo/manual transactional delivery, welcome receipts and generation notices continue independently. StudentCampaign is learning-specific. No canonical business contact, audience or mailbox service exists. |
| packages/build-ai, ai-json, platform-server/src/ai-credits, apps/zoebuild/src/lib/build | productionAiBillingRegistry governs approved routes and pricing. zoeAssistantServiceIntent and project tools are specialized. No general mail dispatcher was found. Expose only implemented operations to trusted adapters. AI needs an authorized actor, approved routing and the same checks as manual edits. |
| hostedProductionRuntimeGrant.ts, privateRunnerAuthority.ts, zoe-infra/hosts/zoebuild/publish-control | Runtime grants are short-lived and bind deployment, owner, project, artifact and fence. The committed gateway and private runner are distinct trust boundaries. Neither grants mail access. V1C needs an explicit revocable capture capability, authenticated private transport, deduplication and abuse limits. Never pass database or mailbox access to a customer runtime. |
| zoeGenerationWorkerLoop.ts, db/src/zoeGenerationOwnership.ts, PaymentOutbox, auth/handoffRedis.ts | Existing fenced ownership, bounded scans, recovery and one-use tickets have domain-specific semantics. Keep contact events in the mutation transaction. Use dedicated mail workers and one scheduling authority. Do not borrow payment leases or run bulk processing on the runner. A timeout after possible acceptance requires reconciliation. |
| build-application/src/cloudflareR2ObjectStore.ts and projectMediaStorage.ts | Reuse managed media and derivative lifecycles for campaigns. Private attachments need separate grants, scanning and remote-image controls. No implicit publishing. |
| customerHostnamePolicy.ts, hostedCustomDomain.ts | Share the ZoeBuild hostname authority and reconciliation. Website routing never proves sender permission. Track MX, SPF, DKIM, DMARC and return path separately. Preserve unrelated records. |
| platform-ui, ui-styles, apps/admin, zoebuild quickSupport.ts | Reuse native header, locale, user menu and theme. Support sessions are delegated and audited. Exclude mail content from existing grants. |
| zoe-infra/hosts/web, apps/payment/scripts/roles.sql | Canonical migrations live in packages/db, separate from legacy root db. Use independent migration owner and restricted roles. WEB owns UI and control, INFRA retains hosting, MAIL and DELIVERY require separate capacity and private networks. Preserve current and previous digest and active dependencies, including in-flight work. |

## Boundaries for subsequent work

Accounts owns identity. Commerce and Store own customers, carts, purchases and orders. Payment owns money and subscriptions. Only ZoeMail can capture communication contacts, record purpose-specific consent and withdrawal, manage audience membership, suppress, authorize delivery, automate and reconcile. A relationship or inquiry confers no subscription. Listmonk receives isolated per-business projections. Postal is a replaceable delivery adapter. Keep provider records and customer credentials out of customer applications and AI.

Before provider adoption verify pinned APIs, vulnerabilities and licenses including Listmonk AGPL obligations. Gate mailbox work on an approved secret boundary, TLS and rebinding-safe network egress. Use one canonical design through MJML and GrapesJS and approve immutable compiled revisions. Recheck sender, current consent, suppression, resources and authority at the final serialized delivery decision. An accepted external message cannot be recalled by a later withdrawal.
## V1A.1 update

The dedicated app is an Accounts consumer. The exact local origin is http://mail.localhost:3006, a separate cookie host from Web and Accounts. The existing central exchange gains an optional, single-use zoemail audience. Web flows remain unmarked. Accounts handles OAuth and provider reuse. Mail consumes only its own browser-bound ticket through the shared Auth.js factory. Session reads check the signed absolute deadline and the member epoch, including after account-wide logout. The product can rotate only an enabled member's matching epoch. The central logout continuation finishes on Accounts and returns to Web.

PlatformBusiness owns the business, members, resources, scoped permissions and administrative audit. Existing project ownership remains authoritative. V1A tenant IDs must be explicitly matched to the business and owner. PlatformResourceAccount and PlatformResourceGrant now support finite versioned business allowances via the existing ledger. Missing, unmetered, revoked and expired grants confer no allowance. Storage uses byte capacity and AI stays on the existing credit ledger.
## V1B · Connected correspondence

The [mailbox implementation](v1b-review.md) uses the shared Accounts exchange, business graph, finite platform grants and dedicated database ownership locks. MailBox binds a provider account to a registered business resource. MailFolder and MailLetter represent a bounded synchronization index. MailAction records admission and reconciliation. Browser and background work reauthorize against the same policy. Customer applications have no route to the credentials or raw SMTP.

Keep V1C inquiry capture behind project-specific capabilities. V1D uses canonical versioned design revisions, MJML and GrapesJS with GrapesJS MJML, shared AI credits and managed media. V1E keeps Listmonk audience projections isolated and uses Postal behind verified sender and consent controls. Durable campaign scheduling, immutable approvals, suppression at delivery, event reconciliation and recovery remain V1 responsibilities. The mailbox worker never consumes campaign jobs.
## V1C · Extend native mail and project inquiries

Website submissions use a bound project and verified mailbox, with a committed inquiry and a transactional delivery checkpoint in one V1A transaction. The provider remains independent of persistence. See [authority and boundaries](v1c-review.md).
## V1D · Add versioned Email Studio and metered design generation

The Studio uses one immutable MJML revision and derives its HTML and text. A delivery worker rechecks the artifact digest before handing off a test. See [authority and boundaries](v1d-review.md).
## V1E · Add consent administration, verified senders and passive delivery adapters

Marketing uses existing contact evidence, explicit suppression and controlled delivery projections. DNS and provider execution are disabled unless the local operator configures them. See [authority and boundaries](v1e-review.md).
## V1F · Bind approval to immutable campaign inputs and checkpoint dispatch

Local campaign creation, validation, approval, scheduling, pause, resume, cancellation, per-recipient execution and outcome reporting are wired to the mail worker. Revised drafts require a separate approval. Existing schedules remain visible until explicitly cancelled. See [authority and boundaries](v1f-review.md).
## V1G · Verify recovery, passive projections and reviewed agent actions

Local verification covered the contact SDK, mailbox, reviewed AI proposals, visual editing, passive Listmonk, worker restart, controlled HTTP delivery, feedback, isolation and restore. Operator acceptance is open. The implementation is development-only. See [authority and boundaries](v1g-review.md).
## V1H · Verify isolated mail integrations and harden delivery boundaries

Local evidence covers the generated inquiry page, native mailbox fixtures, passive Listmonk, restricted PostgreSQL, Redis exchange, Studio and real ClamAV. Production remains blocked. See [authority and boundaries](v1h-review.md).
## V1I · Prepare reproducible mail artifacts and operator release checks

Release preparation is local and non-deploying. The reproducible source inputs and operator procedures are available. No application image, live Postal service or production authorization exists from this work. See [authority and boundaries](v1i-review.md).
