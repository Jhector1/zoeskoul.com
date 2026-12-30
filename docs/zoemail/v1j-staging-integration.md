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
