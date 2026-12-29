# V1A.1 · Local platform integration

Started clean at 1ff9e9210. Local main 1a99432ef differed from the V1A base only in the private Payment Caddy Compose capability. No synchronization, production changes or live credentials. Before integrating, compare Accounts start/issue routes, Auth.js audience, session and logout helpers, origin registration, resource enum, grant relations, migration sequence and manifest with V20. Review any drift together and rerun the isolated checks. Keep the migration additive and preserve existing grants and account cookies.

## Inventory and scope

- apps/accounts central start and issue, packages/app-config and platform-auth, platform-server auth modules and app exports extend the existing local audience, ticket return and logout.
- apps/zoemail config, session and auth routes and additive pnpm lock entries form the native product entry. Only development with explicit origin and business configuration is enabled. Central OAuth credentials stay in Accounts.
- packages/db schema, 20261229130000_platform_business_access and bootstrap pins add the shared graph, optional business grant reference and scoped SQL projection. Platform-server access/business, mail/policy, operations, tests and rehearsal scripts cover permissions and finite entitlements. The original owner-only contact project check remains additional protection. No commercial plan changes.
- The four existing ZoeMail engineering records and this report describe the boundary. Use git show --stat on the milestone for exact paths.

## Executed locally

The original 48 tests and 192 checksums passed before edits. The updated suite passed 40 contract/exchange tests plus 1 admin and 11 restricted database tests. The time-window test initially denied current grants when PostgreSQL used a local timezone. Explicit UTC comparison fixed this. The database rehearsal verified owner transfer, revocation, a stale logout, cross-business isolation, 193 checksums, zero drift and repeated deployment. All six V1A regression groups passed again (521 tests). Type checks passed for platform-auth, platform-server, Accounts and ZoeMail. No browser OAuth or live provider was exercised at this gate.

```sh
pnpm --filter @zoeskoul/db prisma:generate
pnpm --filter @zoeskoul/db build
pnpm exec vitest run packages/platform-server/src/mail/contracts.test.ts packages/platform-server/src/mail/exchange.test.ts
bash packages/platform-server/scripts/zoemail/test-postgres.sh
pnpm --filter @zoeskoul/platform-server typecheck
pnpm --filter @zoeskoul/platform-auth typecheck
pnpm --filter @zoeskoul/accounts typecheck
pnpm --filter @zoeskoul/zoemail typecheck
```

See the V1A report for the regression commands. Local grants reside only in the disposable admin fixture. For recovery close entry, revoke grants and drain before rollback. Preserve scoped records and immutable rollback images. Production membership provisioning, signed-in browser acceptance on all hosts and V20 reconciliation need separate review.
