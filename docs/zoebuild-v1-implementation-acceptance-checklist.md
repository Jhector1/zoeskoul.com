# ZoeBuild V1 implementation and acceptance checklist

Last updated: 2026-12-16 (America/Chicago)

This checklist is maintained from the current locally accepted working tree.
It distinguishes repository implementation, local acceptance, provider verification,
and production activation. Production activation, live payment, public routing,
and database migration remain approval-gated.

## Scope status

| Capability | Repository implementation | Local acceptance | Provider-verified | Production-activated |
| --- | --- | --- | --- | --- |
| Production database query/mutation with confirmation | implemented; bounded query card, exact confirmation, existing production authority | targeted + disposable PostgreSQL passed | no live provider/database verification | no |
| Durable production mutation recovery | implemented; retained receipts, detached transaction proof, auth-transition fencing | targeted authority/journal/recovery tests passed | no live provider verification | no |
| Credit purchase activation and provider metering | implemented; Stripe checkout/webhooks, credit ledger, metered completion | targeted credit/billing tests passed; live-provider acceptance not run | no live provider verification | no |
| Native SEO management | implemented; owner API, persisted settings, published head/robots/sitemap | 3 SEO tests passed; ZoeBuild typecheck passed | no hosted publication verification | no |
| Stripe Connect | not present as a separate payout platform; existing Stripe commerce/subscription path retained | existing Stripe commerce tests passed | no | no |
| Shopify integration | implemented; OAuth, scoped credentials, catalog/cart/checkout/runtime and mutation journal | targeted Shopify tests passed | fixture/provider transport only; no live account | no |
| Zoé Store | implemented; native catalog/cart/checkout/order path | targeted native commerce tests passed | no live payment/provider activation | no |
| Zoé Mail | provider directory metadata only; no verified email workspace/campaign backend | no implementation to accept | no | no |
| Account management | implemented for V1 profile identity, billing portal/plan/credits and project ownership controls | profile/billing tests passed | no live account/provider verification | no |
| Maintenance/draining/reconnect/update UI | implemented in retained Runner/ingress/update tooling and ZoeBuild UI | canonical infrastructure self-test passed; privileged Runner suite passed except 1 intentional skip | no host activation | no |
| Consolidated V1 release acceptance | locally accepted with approval-gated provider/production steps outstanding | workspace typecheck 85/85; package suite 62/62; ZoeBuild app 637/640 (3 env-gated skips); Runner 190/190 (1 env-gated skip) | no | no |

## Verification record

- [x] Full workspace typechecks (85/85 tasks)
- [x] Targeted ZoeBuild/database/commerce regressions (150/150 tests)
- [x] Real disposable PostgreSQL acceptance (1/1 test; independent Unix-socket cluster)
- [ ] D1 production-database query acceptance — no Cloudflare D1 implementation or D1 endpoint exists in this repository; current canonical production application database is isolated PostgreSQL
- [x] Consolidated regression suite executed; canonical wrapper reports only its configured environment-gated skips
- [x] `git diff --check`
- [x] Canonical `zoe-infra/hosts/zoebuild/deploy.sh` self-test and release checks (privileged rerun: PASS)

## Safety gates

- [x] No migration applied to an existing production database
- [x] No live payment or provider write performed
- [x] No production record write enabled
- [x] No public routing changed
- [x] Development and production application databases remain isolated from the platform database
