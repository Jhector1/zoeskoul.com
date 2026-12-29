# ZoeMail architecture decisions · V1

## 001 · Reuse the server package and database

Keep provider-independent operations under packages/platform-server/src/mail. Share Prisma generation, Accounts proof validation and resource arithmetic. No import from an existing customer request path, no new service dependency and no live feature flag. Add independent deployment surfaces only when they serve working capabilities.

## 002 · Explicit business boundary

Use a provisioned, opaque tenant identifier with an owner and an explicit set of ZoeBuild projects. Recheck live ownership. Map a dedicated low-privilege database login to one tenant, independent of mutable request settings. This requires bounded pools and provisioning review before scale-out. No account-wide merge or enrollment. Leave multi-user delegation closed pending a platform membership contract.

## 003 · Contact changes are durable facts

Serialize changes per business initially. Couple normalized identity, purpose, consent evidence, membership, suppression and a redacted event receipt in one database transaction. A retry must match its original operation and authorized scope. Unsubscribe is durable and independent of paid growth. An outbox receipt never proves external delivery. Avoid provider-specific tables and a second scheduler.
## 004 · Central membership and exchange

Use one local app deployment per bound business login at this stage. No tenant choice in request payloads. Only authenticated members may enter. Admins may manage ordinary membership. Only the owner can grant private resource permissions. No project grant implies mailbox or campaign access. The trusted platform control plane uses changeBusiness. Product database roles cannot write that graph directly. Test callbacks remain test-only. The projected policy consumes explicitly scoped expiring grants with no automatic paid tier inference.
## V1B · Provider authority and delivery safety

- Use a shared IMAP and authenticated SMTP adapter for Network Solutions and generic mail. Restrict both suggested and manually entered servers to reviewed domain profiles. Keep all MX records unchanged.
- The provider owns hosted mail. Cache a grant-bounded recent window, render text only and fetch scanned files on demand. Keep personal drafts separate from provider folders. Never delete provider mail on disconnect.
- Commit a submission attempt before external SMTP. Keep BCC only in the transport envelope. Reconcile uncertain acceptance through Sent evidence and operator review. Never turn an ambiguous result into an automatic resend.
- Use only local development grants and explicit mailbox and recipient allowlists. The [live acceptance procedure](network-solutions-acceptance.md) is a separate operator decision.
## V1C

Reused durable preview grants, private runner authorization, V1A capture and outbox, canonical membership and resource checks, V1B attachment validation, scanner, session, composer and sync. Generalized the existing commerce request reader and tenant lock and removed their duplicate loops. The new server composition checks the actual project owner and registered business resource before dispatch. Browser SDK and private bridge have no provider secrets.

Applications and the SDK define the missing form contract. MailForm stores the configuration, MailInquiry the visitor content and MailDelivery a consumer checkpoint tied to MailEvent. The delivery module owns the handoff fence and explicit refusal retries. Workspace hosts project controls. Input and MessageFrame factor shared validation and preview behavior out of commands and page. Render extends the MailParser pipeline. The scanner configuration limits a dedicated Unix socket. No separate subscriber, notification identity or consent store exists.
## V1D

Extended the same command dispatcher, project checks, database outbox, delivery fence, Workspace, shared iframe, composer downloads and storage measurement. The new Studio UI mounts GrapesJS for email components and its native undo history. ZoeBuild's website source editor and project media library depend on its router, credentials, private assets and website runtime. They stay with ZoeBuild. The media projection returns approved published URLs keyed by project and canonical asset hash. No private key, R2 URL generator, image generator, upload path or asset catalog was copied.

The restricted ZoeBuild AI endpoint uses the existing Accounts proof, project reader, resolveBuildAccess, current text model and createRequiredZoeBuildAssistantTransport. The new server compiler is the sole HTML producer for previews, test sends and campaigns. MJML 4.18.0 (MIT) matches [grapesjs-mjml](https://github.com/GrapesJS/mjml) 1.0.8 and its mjml-browser dependency. GrapesJS 0.23.9 and the plugin use BSD-3-Clause. Retain notices. Source editing is intentionally a safe subset of [MJML](https://documentation.mjml.io/). No includes or raw components are accepted.
## V1E

Generalized customerHostnamePolicy into app-config with the original ZoeBuild export and defaults intact. Sending URL extraction adds IDNA without widening the builder contract. Marketing and its native controls call V1A projectContact for subscribers, history, suppression, preferences and bounded evidence imports. Both CSV packages are MIT (csv-parse 7.0.3 and csv-stringify 6.9.0). One hundred records per page or import. ZOEMAIL_OPT_INS holds operator-approved SHA-256 digests of the JSON array [tenant,project,audience,purpose,normalized email,evidence reference]. A bare CSV is insufficient. No separate contact model or consent evaluation.

The sender module and MailSender add challenges and scheduled checks because website ownership alone conveys no right to send. Exact reviewed TXT and CNAME profiles include a separate sender address, SPF, DKIM, DMARC and return path. No DNS writes. Use ZOEMAIL_LANE=dns with ZOEMAIL_DNS_READ=1 only in an approved environment. Registration requires an explicit mail.domain grant.

MailProjection stores IDs and recovery fences, while projection.ts implements [list, subscriber](https://listmonk.app/docs/apis/subscribers/) and [draft campaign projection](https://listmonk.app/docs/apis/campaigns/). The [API user](https://listmonk.app/docs/apis/apis/) needs separate credentials. Deploy only a reviewed passive instance on demand with an isolated DB login per business. A pending create requires identity reconciliation. External lists can lag withdrawals. No Listmonk send, test or schedule start is permitted because that would bypass final suppression. Native tests and scheduling use the canonical queue. The [AGPL license](https://github.com/knadh/listmonk/blob/master/LICENSE) requires license and corresponding source review before distribution or network access to modified versions.

engines.ts owns a loopback-only [Postal API](https://docs.postalserver.io/developer/api/) transport and [event mapping](https://docs.postalserver.io/developer/webhooks/). HMAC verification covers the ingress tenant, millisecond timestamp and raw body. The operator must verify Postal at ingress and sign that envelope. Replay keys use MailEvent. Permanent failures and complaints reuse suppression. Click and open ingestion requires explicit tracking configuration. No native external webhook, live DNS, IP reputation or outbound acceptance has passed. Confirm the deployed Postal version and license before use. Marketing never calls connected SMTP.
## V1F

The project and business access checks, advisory lock, contact membership, resource allowances, immutable studio artifacts, event outbox, lease journal, worker loop and authenticated feedback adapter retain ownership. Added campaign.ts and MailCampaign (migration 20261229180000) because neither a message nor a generation job represents a marketing approval. The scheduled row itself is the only registration. No second cron, external clock, credit store or recipient directory. The new Campaigns view extends Workspace. The new confirmation URL verifies an HMAC tied to a tenant and journal row. Staff revocation cannot invalidate that capability. Suppression in the shared contact mutator now stops pending deliveries for every origin, eliminating separate withdrawal and bounce logic. No dependency or license changes from E.
