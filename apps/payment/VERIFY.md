# V18B reproducible verification

Run in the isolated Payment worktree. Use a clean shell without any staging, production, provider, Redis, database or service credentials. All database rehearsal targets below are freshly created loopback fixtures. Never point these tests at a customer database.

## V18B local results

The tested code through `43359a333` includes the restricted HTTP login, cumulative historical refund checks and neutral merchant return. All synthetic clusters stopped. Both upgrade comparisons preserved the existing billing fingerprints. Postflight found zero consistency failures. The simulated ambiguous payment and refund remain in review as intended.

| Selection | Result |
|---|---|
| Payment suite | 130 passed across 12 files with PostgreSQL. Without a database, 114 passed and 16 skipped |
| Database rehearsal | 8 signed cross-application and 9 AI settlement tests passed. Preflight fingerprints matched after both upgrades. Postflight and HTTP smoke passed |
| Authority and permissions | 16 simultaneous admissions, stale generation, forgotten flags, wrong cluster, wrong environment, crash review, drain, unauthorized transitions and privileges passed in synthetic PostgreSQL. Non-owner SQL tests ran separately from the superuser application fixture |
| Web billing, administration and tutoring payments | 511 passed in 72 files |
| ZoeBuild billing and commerce | 911 passed in 117 files, including callbacks and support restrictions |
| Shared billing and AI | 398 passed, 23 skipped |
| Provider contracts | 11 passed |
| Accounts | 69 passed on the Payment tree. 89 passed from the reviewed Accounts revision against reconciled shared packages. These sets overlap |
| Build | Payment standalone build, 38 unsigned route denials, signed negative paths, health and readiness fixture passed. Payment, platform-server, Web and ZoeBuild typechecks, scoped lint, boundary checks and YAML parsing passed |
| Structural release audit | 0 structural blockers. 25 writer candidates, listed in [the inventory](FILES.md) |
| External evidence | No Docker engine, remote Actions run, provider sandbox, browser SSO, staging, live database or production execution |

Counts overlap across the selections. The 16 PostgreSQL cases are included in the Payment total. The separate authority harness uses 16 simultaneous tickets and tests admission, frozen import denial and inactive-only connections. The tests use simulator responses and synthetic fixtures. The Web and ZoeBuild unit fixtures simulate legacy admission for handlers without a database. The PostgreSQL selections use actual admission. Direct ledger fixtures use an explicit merchant ticket with the setup identity. The standalone HTTP smoke uses a separate non-owner runtime login, including both readiness admissions, a browser return, nonce replay and zero tickets after shutdown. Authenticated end-user operations under real product roles remain unverified. The audit script enumerates candidate writers and prints unresolved dependencies. Review all findings, including diagnostics. Never use the count alone to authorize a release.

### Reproduce V18B checks

Run the preparation commands below first. The preload blocks outbound Node TCP, HTTPS and fetch in the simulator. Use the offline preloader for product regression commands. The Docker test layer also has networking disabled.

```sh
python3 apps/payment/scripts/provenance.py ../zileCommerce
pnpm --filter @zoeskoul/payment test
bash apps/payment/scripts/rehearse.sh
git diff --name-only -z 4320f18da -- '*.ts' '*.tsx' '*.mjs' '*.cjs' '*.mts' | xargs -0 pnpm exec eslint --no-ignore
python3 apps/payment/scripts/release-audit.py
```

For a fresh empty loopback cluster, independently verify the primary system identifier, set the protected admin URL in `ZOE_FRESH_POSTGRES_ADMIN_URL` and run `python3 packages/db/scripts/bootstrap-fresh-database.py --new-database zoe_fresh_$(openssl rand -hex 8) --expected-system-id "$PAYMENT_DB_SYSTEM_ID"`. The guarded bootstrap ran 191 original named migrations, verified 191 checksums, passed schema comparison and repeat deploy with no pending migrations. It orders the dependency before the historical index rename. No deployed SQL was rewritten. The schema now reflects two existing timestamp defaults and one existing reservation index. Use the regular upgrade process for existing installations.

The clean candidate workflow is manual or pull-request scoped and never pushes an image. Configure the repository variable PAYMENT_NODE_IMAGE with a reviewed Node 22 Bookworm image pinned by digest. After review and separate authorization, the GitHub Actions invocation is `gh workflow run payment-candidate.yml --ref <reviewed-ref>` where the workflow exists on the default branch. Verify GITHUB_SHA and the revision label, the local image ID, health 200 and readiness 503 without configuration. A local image ID cannot replace a registry manifest digest. A future production build must originate from a verified clean main commit and retain the preceding immutable digest for rollback.

## Historical V18 results

These results predate V18B. The earlier ZileCommerce suite was not rerun against its working checkout during this verification. The sealed inventory was checked instead.

| Selection | Passed | Other observations |
|---|---:|---|
| Original Zile core checkout, payment, refund, Square, vault and Stripe selection | 619 | 63 Jest suites, read-only source checkout |
| Web billing, admin and Stripe selection | 443 | 56 files |
| ZoeBuild commerce, billing and related UI selection | 890 | 114 files, including 4 tests of opt-in store delegation |
| Shared billing and AI packages | 398 | 42 files passed, 1 skipped. 23 tests gated in this invocation |
| Isolated billing migration and paid-period run | 33 | 2 files. Overlaps the shared run. The local capability operator was left disabled |
| Provider contracts | 11 | 2 files. Corrected the package script's test root after it found no files |
| Cross-application signed Stripe fixtures | 8 | Real PostgreSQL with simulated identity and Stripe |
| AI settlement fixtures | 9 | Real PostgreSQL with synthetic data |
| Payment | 93 | 8 files including 14 PostgreSQL cases. The final local run took 2.96 seconds. This measures local suite duration only |

The counts describe separate selections with overlap. Final executed selections had no failed assertions. The upgrade rehearsal compared counts and fingerprints for 19 existing relations before and after applying V18. The preflight also checked credit aggregates and event distributions. All five postflight checks were zero on the final fresh fixture. Two receipts finished. One payment and one refund stayed in review as intentional ambiguous outcomes. Two older synthetic connections without credentials from early mock-only iterations correctly failed the stricter postflight in the initial scratch cluster. The current fixture creates real encrypted envelopes. The test clusters were stopped.

A plain empty-database migration replay failed before V18 with Prisma P3018 and PostgreSQL 42P01 in `20260724045456_production_hardeing`. The index `TutoringSessionDocument_sessionId_ownerKey_moduleKey_cardKey_to` does not yet exist at that point in history. The existing guarded historical-order rehearsal reproduced the failure, verified its expected source and applied the migration chain including V18 on an isolated target. No deployed migration history was changed. The independent snapshot rehearsal below includes the original SQL-only billing history predicate, which Prisma schema generation alone omitted. The existing simulated Stripe fixture also needed the account identity required by the recent platform fixes.

At V18, the standalone Next build, HTTP smoke, Prisma validation and generation, database build, affected typechecks, scoped ESLint, ZoeBuild boundary check, source checksums, workflow and Compose YAML parsing and Git whitespace checks passed. No Docker image, external CI, browser session, provider acceptance, live data migration, production security assessment or production load test was completed.

## Prepare and build

Use the repository's pnpm version, Node 22 and PostgreSQL tools on PATH. Local verification used PostgreSQL 18. The dependency graph includes existing app code compiled into the Payment candidate.

```sh
git branch --show-current
git rev-parse HEAD
shasum -a 256 -c apps/payment/zile.sha256
pnpm install --frozen-lockfile --ignore-scripts
export DATABASE_URL=postgresql://localhost:55489/payment_v18
pnpm --filter @zoeskoul/db exec prisma validate
pnpm --filter @zoeskoul/db prisma:generate
pnpm --filter @zoeskoul/db build
pnpm -r --filter @zoeskoul/curriculum-runtime... run build
pnpm --filter @zoeskoul/progress-contracts --filter @zoeskoul/pty-auth --filter @zoeskoul/curriculum-compiler run build
pnpm --filter @zoeskoul/db typecheck
pnpm --filter @zoeskoul/platform-server typecheck
pnpm --filter @zoeskoul/provider-contracts typecheck
pnpm --filter @zoeskoul/payment typecheck
pnpm --filter @zoeskoul/zoebuild exec tsc --noEmit
pnpm --filter @zoeskoul/web exec tsc --noEmit
pnpm --filter @zoeskoul/zoebuild run check:boundary
NEXT_TELEMETRY_DISABLED=1 NEXT_PUBLIC_WEBSITE_ORIGIN=https://zoeskoul.test NEXT_PUBLIC_ZOEBUILD_ORIGIN=https://zoebuild.test pnpm --filter @zoeskoul/payment build
unset DATABASE_URL
```

## V18B regression selections

The archived Accounts fixture uses the reconciled shared packages and local dependencies. The original Accounts worktree is never switched. Run in a clean shell from the Payment root.

```sh
export NODE_OPTIONS="--require=$PWD/apps/payment/scripts/no-network.cjs"
pnpm --filter @zoeskoul/web exec vitest run src/app/api/account/zoebuild-ai-access src/app/api/tutoring/credits src/app/api/tutoring/payment-method src/lib/tutoring/tutoringCredit src/lib/tutoring/tutoringSaved src/lib/tutoring/tutoringEmbeddedCheckout src/lib/billing src/app/api/billing src/app/api/stripe src/components/billing src/app/api/admin/builder-plans src/app/api/admin/billing-promotions --exclude '**/*.acceptance.test.ts'
pnpm --filter @zoeskoul/zoebuild exec vitest run apps/zoebuild/src/lib/build/buildSecretStore apps/zoebuild/src/app/api/payment apps/zoebuild/src/lib/billing apps/zoebuild/src/app/api/billing apps/zoebuild/src/lib/commerce 'apps/zoebuild/src/app/[locale]/billing' --exclude '**/*.acceptance.test.ts'
pnpm exec vitest run packages/platform-server/src/billing packages/platform-server/src/ai-credits --exclude '**/*.acceptance.test.ts'
pnpm --filter @zoeskoul/provider-contracts test
pnpm --filter @zoeskoul/accounts test
pnpm --filter @zoeskoul/zoebuild run check:boundary
mkdir -p tmp
fixture=$(mktemp -d "$PWD/tmp/v18b-accounts.XXXXXXXX")
git archive da6df70024c2717c65316172242844064549e8ad apps/accounts zoe-infra/hosts/web/keycloak-logout.production.json zoe-infra/hosts/web/keycloak-logout.staging.json | tar -x -C "$fixture"
ln -s "$PWD/node_modules" "$fixture/node_modules"
ln -s "$PWD/packages" "$fixture/packages"
ln -s "$PWD/apps/accounts/node_modules" "$fixture/apps/accounts/node_modules"
pnpm --dir "$fixture/apps/accounts" exec vitest run
unset NODE_OPTIONS
git diff --check 4320f18da
```

## Isolated migration, concurrency and HTTP verification

```sh
bash apps/payment/scripts/rehearse.sh
```

The rehearsal provisions a separate loopback cluster on port 55491 and uses port 13019 for standalone HTTP. It retains its own fixture directory after shutdown. It verifies a pre-V18 schema snapshot, runs the cross-application and AI fixtures, compares preflight outputs, applies the V18 and V18B SQL in separate transactions, checks role permissions and concurrency, runs the full Payment suite, enforces postflight and tests the standalone artifact. Running `pnpm --filter @zoeskoul/payment test` alone skips the database cases.

The suite exercises 12 concurrent claims for the same order, a single provider request, competing settlement attempts, duplicate notifications, interrupted delivery and acknowledgment, replay, expiry, tenant and environment checks, consent claim concurrency, refresh fencing, incomplete provider responses, partial refunds, revoked bindings, inactive credential import and rewrap. Worker recovery is simulated through persisted state and subsequent ticks. The smoke starts and stops the actual Next server. It verifies health, readiness, unsigned denial on all registered operations, selected signed paths, origin enforcement, replay, store callback and webhook rejection. These checks do not authenticate a real customer.

## Release configuration checks

```sh
node -e 'const yaml=require("./node_modules/.pnpm/yaml@2.8.3/node_modules/yaml"); for(const f of [".github/workflows/payment-candidate.yml","zoe-infra/hosts/web/docker-compose.payment.yml"]) console.log(Object.keys(yaml.parse(require("fs").readFileSync(f,"utf8"))))'
```

The image job is defined in [payment-candidate.yml](../../.github/workflows/payment-candidate.yml). It requires a reviewed Node 22 Bookworm base digest in `PAYMENT_NODE_IMAGE`. Its Docker build and network-isolated liveness smoke are pending a Docker-capable runner. No deployment command is included.
