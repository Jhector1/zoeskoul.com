# ZoeBuild V1 implementation and acceptance checklist

Last updated: 2026-12-16 (America/Chicago)

## Current continuation (accepted baseline b0d7124)

The attached December 16 request narrows this release to maintenance recovery,
publishing, compatible custom-domain renewal, commercial activation readiness,
and consolidated acceptance. Standalone Zoé Mail, Zoé Commerce, and Stripe
Connect are excluded. Preserve the accepted Free/chat, database-command, and
Shopify implementations. The older status table below records historical local
checks, not acceptance of this continuation or evidence of live activation.

- [x] Confirm clean checkout on `release/zoebuild-v1-candidate-20261212`,
  HEAD `b0d7124ed2cd6a3a186185bf6dfee2dafbf0ca9d`.
- [x] Inspect ingress signer, deployment preparation, detached update and
  rollback, retained-publication snapshots, independent renewal handoff and
  occupied gateway transition before editing.
- [ ] Resolve ingress uncertainty with defensible lifecycle evidence; do not
  clear the flag, force a restart, or treat idle counters as completion proof.
- [ ] Verify custom-domain gateway/renewal compatibility and policy activation.
- [ ] Review publishing and commercial flow gaps against accepted source.
- [ ] Full workspace typechecks for the final source.
- [ ] Focused regression and canonical infrastructure self-tests.
- [ ] Real disposable PostgreSQL migration and billing acceptance.
- [ ] Consolidated app/Runner/package regressions; enumerate every skip.
- [ ] Refresh read-only production evidence using canonical tooling.
- [ ] Preserve accepted source through the canonical release builder and
  produce one immutable image set only after acceptance.
- [ ] Stage, rehearse migrations, and prepare activation evidence.
- [ ] Customer browser/provider acceptance (separate from local fixtures).

Codex reported a successful read-only production ingress observation after
adding explicit cached authentication. The signer remained open with one
in-flight request, uncertainty true, and restart count zero. The previous
interactive-terminal error was superseded for that observation. No recovery
or maintenance authorization follows from the diagnostic. The last operator
workload snapshot retained one active hosted selection and six checkpoints;
all six busy counters were zero. Refresh evidence before any mutation.

Codex reported 85/85 workspace typecheck tasks, 26 billing/commercial and two
domain/renewal PostgreSQL tests passing with 178 migrations accounted for.
Its run was interrupted by the usage limit. Independent review replayed the
five exported changes against the reconstructed accepted baseline, verified
all five hashes, ran 13/13 signer network tests, and completed the canonical
`deployment-self-test` locally (no host access). This does not certify the
final workspace, live browser reconnection, or historical ingress recovery.
The earlier operator acceptance independently recorded 4,511 application and
86 commercial tests passing, followed by 19/19 disposable billing tests.
Remaining environment-gated tests must be accounted for before release.

This checklist is maintained from the current locally accepted working tree.
It distinguishes repository implementation, local acceptance, provider verification,
and production activation. Production activation, live payment, public routing,
and database migration remain approval-gated.

## Scope status

| Capability | Repository implementation | Local acceptance | Provider-verified | Production-activated |
| --- | --- | --- | --- | --- |
| Production database query/mutation with confirmation | implemented; bounded query card, exact confirmation, existing production authority | targeted + disposable PostgreSQL passed | no live provider/database verification | no |
| Durable production mutation recovery | implemented; retained receipts, detached transaction proof, auth-transition fencing; full restore-lifecycle proof remains outstanding | targeted authority/journal/recovery tests passed | no live provider verification | no |
| Credit purchase activation and provider metering | implemented checkout/webhooks, credit ledger and metered completion; catalog and live funding activation pending | targeted credit/billing tests passed; live-provider acceptance not run | live product/price read review passed; provider metering and merchant fee review remain pending | no |
| Native SEO management | implemented; owner API, persisted settings, static publication head/robots/sitemap; hosted SEO acceptance incomplete | 3 SEO tests passed; ZoeBuild typecheck passed | no hosted publication verification | no |
| Stripe Connect | not present as a separate payout platform; existing Stripe commerce/subscription path retained | existing Stripe commerce tests passed | no | no |
| Shopify integration | implemented; OAuth, scoped credentials, catalog/cart/checkout/runtime and mutation journal | targeted Shopify tests passed | fixture/provider transport only; no live account | no |
| Zoé Store | implemented; native catalog/cart/checkout/order path | targeted native commerce tests passed | no live payment/provider activation | no |
| Zoé Mail | provider directory metadata only; no verified email workspace/campaign backend | no implementation to accept | no | no |
| Account management | implemented for V1 profile identity, billing portal/plan/credits and project ownership controls | profile/billing tests passed | no live account/provider verification | no |
| Maintenance/draining/reconnect/update UI | existing retained Runner/ingress/update tooling and ZoeBuild UI; staggered maintenance-page refresh added; historical ingress recovery incomplete | canonical infrastructure self-test passed; privileged Runner suite passed except 1 intentional skip | no host activation | no |
| Consolidated V1 release acceptance | incomplete; canonical wrapper rejects skips | historical workspace typecheck 85/85; package suite 62/62; ZoeBuild app 637/640 (3 env-gated skips); Runner 190/190 (1 env-gated skip) | no | no |

## Verification record

- [x] Full workspace typechecks (85/85 tasks)
- [x] Targeted ZoeBuild/database/commerce regressions (150/150 tests)
- [x] Real disposable PostgreSQL acceptance (1/1 test; independent Unix-socket cluster)
- [ ] Live D1 production-database query-card acceptance — D1 is the internal increment name, not Cloudflare D1. The query card is implemented against the isolated production PostgreSQL authority; live customer acceptance remains outstanding.
- [x] Consolidated regression suite executed; canonical wrapper reports only its configured environment-gated skips
- [x] `git diff --check`
- [x] Canonical `zoe-infra/hosts/zoebuild/deploy.sh` self-test and release checks (privileged rerun: PASS)

## Safety gates

- [x] No migration applied to an existing production database
- [x] No live payment or provider write performed
- [x] No production record write enabled
- [x] No public routing changed
- [x] Development and production application databases remain isolated from the platform database
