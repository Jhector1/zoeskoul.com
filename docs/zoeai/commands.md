# Verification commands

Run from a clean checkout in an isolated development environment using Node 22.23.1 and pnpm 10.33.0. See [setup](runbook.md). Some grouped suites intentionally overlap. The initial tests used the pinned candidate and final tests ran on the isolated feature worktree. Use local paths for PG17, Chrome and the installed starter fixture. No real AI keys, billing approvals or configured service database should be present.

```sh
mkdir -p tmp/zoeai-v11
pnpm --filter @zoeskoul/pty-auth build
for p in zoeai ai-core ai-client zoebuild zoemail; do pnpm --filter @zoeskoul/$p typecheck; done
pnpm --filter @zoeskoul/zoebuild test --maxWorkers=4 --testTimeout=30000 --reporter=json --outputFile=$PWD/tmp/zoeai-v11/build4.json
pnpm --filter @zoeskoul/zoebuild test src/app/api/build/plan/ multimodalBuildPlan zoeMailAgent zoeTanstackAgentProposalRoute v1LocalProjectTextBilling --maxWorkers=2
for p in accounts payment zoemail; do pnpm --filter @zoeskoul/$p test --maxWorkers=2 --testTimeout=30000; done
pnpm --filter @zoeskoul/runner test --maxWorkers=3 --testTimeout=30000
pnpm exec vitest run packages/ai-json/src packages/build-ai/src packages/build-routing/src packages/platform-server/src/ai-credits packages/db/src --exclude '**/*.acceptance.test.ts' --maxWorkers=2
ZOEMAIL_CHECK_PRICING=1 ZOEBUILD_FIXTURE_NODE_MODULES="$STARTER_NODE_MODULES" pnpm --filter @zoeskoul/zoebuild test importedCompatibility.test.ts zoeMailAgent.test.ts --maxWorkers=1
node scripts/zoeai/inventory.mjs
python3 packages/db/scripts/bootstrap-fresh-database.py --self-test
python3 -B packages/platform-server/scripts/zoemail/staging-ledger.py --self-test
node scripts/run-isolated-billing-postgres.mjs --fresh-local --managed-binary
bash scripts/zoeai/product-postgres.sh
ZOEAI_PREVIEW=1 sh scripts/zoeai/postgres.sh
bash scripts/zoeai/process-smoke.sh
```

The local tools used PostgreSQL 18.3 for socket fixtures and a separate PostgreSQL 17 toolchain for the following runs. The PostgreSQL 17 path was /private/tmp/zoe22pg/package/native/bin. CHROME was /Applications/Google Chrome.app/Contents/MacOS/Google Chrome. COMPOSE was /usr/local/lib/docker/cli-plugins/docker-compose. The imported app used the existing tmp/v16d3b/starter/node_modules fixture. The browser script launches only isolated loopback services.

```sh
env -i HOME="$HOME" PATH="$PG17:$PATH" TMPDIR="$TMPDIR" LC_ALL=C CI=1 bash scripts/zoeai/payments.sh
env -i PATH="$PATH" HOME="$HOME" TMPDIR="$TMPDIR" LC_ALL=C CI=1 NEXT_TELEMETRY_DISABLED=1 ZOEMAIL_BROWSER=1 ZOEMAIL_PG17_BIN="$PG17" ZOEMAIL_CHROMIUM="$CHROME" bash packages/platform-server/scripts/zoemail/test-postgres.sh
env -i PATH="$PATH" HOME="$HOME" TMPDIR="$TMPDIR" LC_ALL=C CI=1 NEXT_TELEMETRY_DISABLED=1 ZOEMAIL_BROWSER=1 ZOEMAIL_PG17_BIN="$PG17" ZOEMAIL_CHROMIUM="$CHROME" bash packages/platform-server/scripts/zoemail/test-postgres.sh exchange
env -i PATH="$PATH" HOME="$HOME" TMPDIR="$TMPDIR" LC_ALL=C CI=1 ZOEMAIL_COMPOSE="$COMPOSE" ZOEMAIL_PG17_BIN="$PG17" bash packages/platform-server/scripts/zoemail/test-first-tenant.sh
ZOEAI_DIGEST=$(printf '%064d' 1) ZOEAI_PRIVATE_NETWORK=fixture ZOEAI_APPROVAL_DIRECTORY="$PWD/tmp/zoeai-v11" ZOEAI_GATEWAY_ENV=/dev/null ZOEAI_WORKER_ENV=/dev/null "$COMPOSE" -f zoe-infra/hosts/zoeai/compose.yaml config --services
```

The first-tenant script creates its own database, invokes the full fresh bootstrap with the expected local system identifier and deletes only its temporary cluster. The separate fresh run used the same bootstrap with a newly initialized cluster and database name zoe_fresh_localzoeai. The synthetic operator rehearsal supplied the pg_dump archive created by postgres.sh and its SHA-256 to operator-restore.sh. For real data follow the independent [release gate](runbook.md).

The following reproduces the isolated dependency check with a populated offline pnpm store and without Docker. The local fixture directory is temporary. The scanner and smoke harness never import files from a live product checkout at runtime.

```sh
set -e
d=$(mktemp -d "$PWD/tmp/zoeai-v11/closure-XXXXXXXX")
git archive HEAD package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json packages apps/zoebuild/src/lib apps/zoeai | tar -xf - -C "$d"
(
  cd "$d"
  CI=1 pnpm install --offline --store-dir "$STORE" --filter @zoeskoul/zoeai... --prod=false --ignore-scripts --frozen-lockfile
  export DATABASE_URL=postgresql://unused:unused@127.0.0.1:1/unused
  pnpm --filter @zoeskoul/db prisma:generate
  pnpm --filter @zoeskoul/db build
  pnpm --filter @zoeskoul/zoeai build
  mv apps/zoebuild "$d/omitted-build"
)
bash scripts/zoeai/process-smoke.sh "$d/apps/zoeai"
```

## V1.2D1 browser measurement

The browser fixture installs a DOM mutation observer before starting each arm.
The product checkpoint writes the staged source and returns without awaiting
Playwright visibility. Both arms have the same explicit 500 ms synthetic delay
in the third model action to create an independent overlap window. The Node
receipt of the DOM event includes browser IPC overhead and is not a pixel-paint
measurement. The observer requires the original document identity and the first
visible title before the final model action and before completion.

The raw trace includes `writeToVisible`, `overlapMs` and
`observationWindowMs`. Report the two arms separately, excluding warmups. The
new total execution times include the explicit fixture delay, so do not compare
them directly with the old blocking-checkpoint totals or with real inference.
This change does not modify production orchestration, authorization or HMR.

## V1.2E6 sustained foreground acceptance

The existing private PostgreSQL suite now holds two synthetic background
provider calls (application and research) at a four-slot provider limit and
runs repeated pairs of Mail and live-edit requests before releasing either
background call. Every request must complete exactly once; all foreground
requests must complete while both background attempts are still running.
The default is eight rounds, with 100 rounds for the extended run:

```sh
ZOEAI_LOAD_ROUNDS=100 ZOEAI_PREVIEW=1 sh scripts/zoeai/postgres.sh
```

The `foregroundSaturation` record reports separate first-progress and
completion p50, p95, p99 and maximum values per foreground lane, measured
from client submission. It includes actual HTTP, durable dispatch, encrypted
frames and worker scheduling, but synthetic inference and fixture authority.
The sample is not a production SLO or a real provider throughput test.
Performance budgets should be reviewed across repeated runs rather than
adding host-sensitive hard timing assertions to the functional suite.

V1.2E7A: the public search provider request has moved to ZoeAI; run the existing Build presentation suite and the ZoeAI suite together. The historical operator test remains at its original path and imports the provider implementation for testing only. Run it from the repository with `bash zoe-infra/hosts/zoebuild/deploy.sh live-web-search-self-test`, which uses the ZoeAI package’s installed TypeScript loader. No live request is used by these tests.
