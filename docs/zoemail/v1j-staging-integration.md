# V1J1 — shared staging reconciliation and Accounts admission

Candidate source baseline: feature `7a47aed3ae3b5038ad5ee5bc625b45f4ca7faa6e`, main `2984e008abf3bbbceeccd40cd20f34990d3114f8`, common ancestor `2b6f79566b6451a8f75d35057782997af163c668`. Apply this change only after merging those two exact revisions in a staging integration branch. The supplied V20 main delta applied to the feature snapshot without conflicts; the V20 production-origin transport hardening and Payment edge change are preserved.

## Completed offline checks

- Existing staging PostgreSQL 17 ledger: 191 successful canonical migration names and checksums, plus the one expected historical rolled-back entry. Eight pending Mail migrations. No main-side migration changes. The existing database must not use the fresh bootstrap procedure.
- `staging-ledger.py` reuses the canonical migration manifest and verifies either the exact before or after ledger, including the historical rolled-back record. It performs no database access. Self-test: two accepted and eight rejected ledgers.
- Shared Accounts exchange adds opt-in staging admission for the exact `https://mail.zoeskoul.test/` root, uses existing staging Keycloak and one-use browser-bound tickets, denies wrong audiences and production Mail exchange. Existing web/builder origins and development Mail exchange preserved.
- 25 direct source-contract checks passed using Node and TypeScript transpilation, with the `server-only` marker stubbed and an in-memory Redis implementation. This is not the full Vitest suite, TypeScript workspace typecheck, real Redis, or OAuth acceptance.

## Gate and non-activation

`ZOEMAIL_STAGING_ENABLED=1` is a future explicit Accounts admission flag. It also requires the existing staging authority configuration, exact `ZOESKOUL_MAIL_ORIGIN=https://mail.zoeskoul.test`, and inclusion of that origin in `ZOESKOUL_TRUSTED_BROWSER_ORIGINS`. No deployment configuration sets it in this change. Do not set it on a running service yet.

The Mail application, worker, provider dispatch and ZoeBuild bridges remain development-only. This is the first integration patch, NOT a deployable full staging release. No migration, production controller, runtime gates, provider credentials, Compose overlays, ingress, or running services are modified here.

## Next acceptance gates (same shared staging environment)

1. Rehearse the eight additive migrations on a protected copy of the existing PostgreSQL 17 database, preserving the migration ledger and roles. Compare pre/post schema, Payment preflight, role permissions including inherited/default privileges, forced or effective RLS and cross-tenant isolation; verify restoration. Obtain a fresh ledger before any later cutover. Existing PostgreSQL 18 rehearsal is retained as evidence, not as a second permanent authority.
2. Extend the canonical staging DB attestation to support an explicitly restricted Mail runtime login. Do not give the Mail app the general platform role. Bind one authorized staging business using the existing verified Accounts principal and canonical business/resource ledger; no fixture SQL. The current app is one configured tenant per runtime, not automatic multi-tenant routing.
3. Implement Mail staging runtime configuration, secure cookies, global logout, and HTTPS origin validation; use existing Accounts, identity Redis and DB. Preserve every production-denial guard. Review private cross-service host and credential bindings for generated forms and metered AI (currently loopback and development-only), plus unsubscribe origin and media authority. Keep real provider dispatch gated.
4. Build all affected candidate images at the same reviewed revision. Inspect exact deployed Compose overlays and Caddy configuration (not included in the source archive) and use their existing network/identity contracts. Run real Keycloak SSO and logout, Payment and ZoeBuild regressions, private browser/worker acceptance, scanner and authorized mailbox, Postal and AI/R2 acceptance. No commercial grants, real recipient delivery or live pricing without approval.
5. Retain rollback digests and restore evidence. Retire the rehearsal-only resources only after integrated staging passes. No production activation.

### V1J2 — restricted HTTPS browser runtime (not an activation command)

- Same staging Accounts issuer, canonical exchange, secure cookies, durable account epoch and identity Redis. Mail explicitly requires the staging-only admission flag, trusted exact Mail origin, a unique `AUTH_SECRET` and `AUTH_URL=https://mail.zoeskoul.test`.
- Mail service only: `ZOEMAIL_RUNTIME_LOGIN=zoe_mail_tenant_<slug>`, `ZOEMAIL_BUSINESS=<existing authorized business id>`, a password-bearing `DATABASE_URL` on the canonical PostgreSQL 17 staging host, and no `ZOEMAIL_LOCAL=1`. Do not set the runtime-login variable on Accounts, Web, Builder or Payment. A normal product role is not a Mail runtime credential. Apply `staging-attestation.sql` only after the canonical restricted role installer in the restored staging rehearsal, with the cluster identity and Payment preflight checked.
- Actual database checks require the pinned cluster/database/schema/port, primary PG17, a nonprivileged inherited tenant login, no additional direct membership or admin option, and the enabled tenant mapping. No database migration or history edits in V1J2.
- Mail ingress must preserve the exact Host, overwrite X-Forwarded-Host/Proto/Port with the approved TLS values, strip Forwarded and prohibit direct listener access. Health probes must pass those same headers from the private ingress network.
- Authenticated inbox listing and epoch-fenced logout are the initial browser acceptance scope. External mailbox access, all Mail mutation commands, application ingress, Postal callbacks, unsubscribe mutations and worker execution remain gated by the existing development-only policy or explicit route rejection. No commercial activation. Full worker/transport and business provisioning are subsequent reviewed work, not implied by an HTTP health response.
- Rehearse migration/role compatibility against a restored PG17 staging copy before any shared staging database writes; verify Keycloak SSO, secure cookie behavior and cross-product global logout in the real browser before declaring this milestone accepted.

### V1J4 — Operator enrollment rehearsal

The existing V1J3 restored clone is the only admitted database for `staging-enrollment.ts`. It requires an existing Keycloak user with an existing durable Accounts epoch, but never creates a browser proof. It reuses the canonical business mutation implementation and resource-account lock, records the named operator in the audit log, and creates six expiring noncommercial mailbox grants. It creates no payment, AI, marketing or send entitlement. The restricted login has no password and is used only for role checks on the clone. Existing businesses, resource accounts and runtime login names are not overwritten. Live staging enrollment and runtime secrets require a separate reviewed activation plan.

### V1J5A: native staging mailbox runtime
- Shared staging DB attestation is reused by the web runtime and CLI sync worker. Production admission remains closed.
- `ZOEMAIL_STAGING_MAILBOX_ENABLED=1` admits reviewed mailbox actions only; existing exact provider/account allowlists, TLS, quotas, encryption and scanner checks remain mandatory. `ZOEMAIL_STAGING_SYNC_ENABLED=1` additionally requires `ZOEMAIL_LANE=sync`.
- Sending requires `ZOEMAIL_STAGING_SEND_ENABLED=1` plus the existing recipient allowlist, permission and business-send allowance. No send grant is created by this patch.
- Forms, AI, remote image fetches, provider draft mirroring, marketing, Postal and other worker lanes remain closed in native staging until their own integration gates are implemented.

### V1J5B — private form intake and manual studio

- Use `ZOEMAIL_STAGING_FORMS_ENABLED=1` on the native staging ZoeBuild and Mail runtimes, an independent 64-hex `ZOEMAIL_GATEWAY_SECRET`, and a dedicated private service network with Mail DNS `zoemail`. Mail also needs its mailbox admission flag, bound project, `mail.forms` permission and canonical contact/storage grants. The public Caddy route MUST deny `/api/application`; do not publish port 3006 or share the secret with a runner/customer. No public hosted intake or private application notifications are enabled here; authenticated preview only. No acknowledgment or delivery worker is authorized.
- `ZOEMAIL_STAGING_STUDIO_ENABLED=1` admits manual text-only design revision operations using existing `mail.studio` and storage grants. No model generation, image publication, test sends, campaign, or Postal activation. A static URL mapping is not a staging publication authority. Existing local acceptance remains available.
- Next acceptance: real private network/Next ingress, project ownership and permission revocation, scanner, idempotency and quota denial, and explicit staging project enrollment; model pricing approval and canonical immutable publication lookup remain separate gates.

### Integrated staging candidate build preparation

The existing `build-zoebuild-image.yml` manual workflow admits the exact `staging/zoemail-v1j` branch for the same Web, ZoeBuild, Accounts, Payment and signer selection as V19, plus the canonical Mail archive builder called as a reusable workflow. Require native HMR and a reviewed explicit Mail Node base digest. Mail builds the `release` target, starts with no network or credentials, verifies the expected HTTP 503 guard and clean stop, and publishes a revision-bound staging tag only after that check. The prior development acceptance job stays available on the original feature branch. No production selection or promotion is authorized. These build gates are not integrated readiness.

Do not dispatch until the final candidate source and staging runtime configuration are reviewed. The live AI price/funding gate, canonical public media publication, public forms, Postal and marketing remain separate acceptance requirements.

### V1J6B — staging ingress and initial runtime overlay (source preparation only)

- Add the Mail service to the existing `zoeskoul-web` project, not a new database or Accounts project. Reuse `zoeskoul_db_private` and `zoeskoul-build-handoff-private`. A new internal, external-to-Compose ingress network `zoeskoul-zoemail-stage-ingress-private` must be created and connected only to the reviewed Caddy and Mail service during activation. No host port, public network, provider egress, scanner, or worker in this initial overlay.
- The Mail image must be a reviewed immutable digest from the coordinated candidate build. Render only with an operator-created private runtime env file containing the restricted live staging tenant login, canonical Redis URL, actual cluster ID, authorized business and distinct Auth secret. Example placeholders are not runnable. Do not print rendered secret-bearing Compose configuration. Explicit admission, all mutation/transport flags off by default. Current role enrollment script only admits the rehearsal cluster; actual staging enrollment is a separate gate.
- Caddy candidate adds only `mail.zoeskoul.test` with local TLS, exact forwarded authority, discard access logs and a narrow browser route allowlist. All other routes (including `/api/application`, `/api/events`, `/api/unsubscribe`) receive 404. The fragment does not modify the mounted live Caddyfile; validate the combined candidate with the actual Caddy image and compare existing routes before a reviewed reload. Verify logging, certificate trust, browser hostname resolution and rejection of direct/forged ingress separately.
- Enable exact Mail admission on the existing Accounts service only after candidate verification; preserve its other trusted origins. ZoeBuild's observed staging container has no central staging authority flags; its private form bridge must receive a reviewed minimal staging attestation config and a separate private form network before that feature is enabled. Do not copy Accounts OAuth secrets to ZoeBuild or Mail. No change to Payment, Web, database or Keycloak service configuration here.
- The healthcheck validates only the configured inbox shell and the actual shared DB/Redis attestation via the existing endpoint. Full SSO, logout, provider, worker, form, AI, R2, Postal and marketing acceptance are still required. This patch neither creates networks nor starts containers or migrates the shared database.
