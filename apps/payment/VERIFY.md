# V18 reproducible verification

Run in the isolated Payment worktree. Use a clean shell without any staging, production, provider, Redis, database or service credentials. All database rehearsal targets below are freshly created loopback fixtures. Never point these tests at a customer database.

## Observed results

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

The standalone Next build, HTTP smoke, Prisma validation and generation, database build, affected typechecks, scoped ESLint, ZoeBuild boundary check, source checksums, workflow and Compose YAML parsing and Git whitespace checks passed. No Docker image, external CI, browser session, provider acceptance, live data migration, production security assessment or production load test was completed.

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
pnpm --filter @zoeskoul/payment build
unset DATABASE_URL
```

## Regression selections

```sh
pnpm --filter @zoeskoul/provider-contracts test
pnpm --filter @zoeskoul/web exec vitest run src/lib/billing src/app/api/billing src/app/api/stripe src/components/billing src/app/api/admin/builder-plans src/app/api/admin/billing-promotions --exclude '**/*.acceptance.test.ts'
pnpm --filter @zoeskoul/zoebuild exec vitest run apps/zoebuild/src/lib/billing apps/zoebuild/src/app/api/billing apps/zoebuild/src/lib/commerce 'apps/zoebuild/src/app/[locale]/billing' --exclude '**/*.acceptance.test.ts'
pnpm exec vitest run packages/platform-server/src/billing packages/platform-server/src/ai-credits --exclude '**/*.acceptance.test.ts'
(cd ../zileCommerce/packages/core && ../../node_modules/.bin/jest --runInBand --no-cache --config jest.config.cjs --testPathPatterns='(stripe|square|merchant-provider|payment|refund|checkout)')
git diff --name-only -z 7e8cec877 -- '*.ts' '*.tsx' '*.mjs' '*.mts' | xargs -0 pnpm exec eslint --no-ignore
git diff --check 7e8cec877
```

## Isolated migration, concurrency and HTTP verification

```sh
node scripts/run-isolated-billing-postgres.mjs --fresh-local --pg-bin="$(pg_config --bindir)"
bash apps/payment/scripts/rehearse.sh
```

The first command uses the existing repository guard and disposes only of its own synthetic cluster. The second provisions a separate loopback cluster on port 55491 and uses port 13019 for standalone HTTP. It retains its own fixture directory after shutdown. It verifies a pre-V18 schema snapshot, runs the cross-application and AI fixtures, compares preflight outputs, executes the V18 SQL in a transaction, runs the full Payment suite, enforces postflight and tests the standalone artifact. Running `pnpm --filter @zoeskoul/payment test` alone skips the database cases.

The suite exercises 12 concurrent claims for the same order, a single provider request, competing settlement attempts, duplicate notifications, interrupted delivery and acknowledgment, replay, expiry, tenant and environment checks, consent claim concurrency, refresh fencing, incomplete provider responses, partial refunds, revoked bindings, inactive credential import and rewrap. Worker recovery is simulated through persisted state and subsequent ticks. The smoke starts and stops the actual Next server. It verifies health, readiness, unsigned denial on all registered operations, selected signed paths, origin enforcement, replay, store callback and webhook rejection. These checks do not authenticate a real customer.

## Release configuration checks

```sh
node -e 'const yaml=require("./node_modules/.pnpm/yaml@2.8.3/node_modules/yaml"); for(const f of [".github/workflows/payment-candidate.yml","zoe-infra/hosts/web/docker-compose.payment.yml"]) console.log(Object.keys(yaml.parse(require("fs").readFileSync(f,"utf8"))))'
```

The image job is defined in [payment-candidate.yml](../../.github/workflows/payment-candidate.yml). It requires a reviewed Node 22 Bookworm base digest in `PAYMENT_NODE_IMAGE`. Its Docker build and network-isolated liveness smoke are pending a Docker-capable runner. No deployment command is included.
