#!/usr/bin/env bash
# Local test runner. No image build, remote access, or production activation.
set -euo pipefail
cd "$(dirname "$0")/../.."
umask 077
test "$(id -u)" != 0
test -z "${DATABASE_URL-}${ADMIN_DATABASE_URL-}${WEB_DATABASE_URL-}${DIRECT_URL-}${PGHOST-}${PGSERVICE-}"
export ZOE_POSTGRES_BIN="${ZOE_POSTGRES_BIN:-$(dirname "$(command -v pg_ctl)")}"
export PATH="$ZOE_POSTGRES_BIN:$PATH"
for file in migrations accepted-223 combined; do shasum -a 256 -c "docs/zoehosting/$file.sha256"; done
git diff --check 65c030be59c40f4c63b11bd0d7a79243e05830af HEAD
pnpm install --offline --frozen-lockfile --ignore-scripts
(export DATABASE_URL=postgresql://placeholder:placeholder@127.0.0.1:5432/placeholder; pnpm --filter @zoeskoul/db exec prisma generate && pnpm --filter '@zoeskoul/zoebuild^...' --filter '@zoeskoul/db...' --filter '@zoeskoul/curriculum-registry...' --filter '@zoeskoul/curriculum-runtime...' --fail-if-no-match run --if-present build)
pnpm --filter @zoeskoul/pty-auth build
pnpm --filter @zoeskoul/zoehosting --filter @zoeskoul/zoestorage --filter @zoeskoul/storage-client --filter @zoeskoul/zoebuild --filter @zoeskoul/hosting-client --filter @zoeskoul/hosting-core --no-bail typecheck
pnpm --filter @zoeskoul/zoebuild check:boundary
node --experimental-strip-types --test scripts/zoehosting/*.test.mjs
pnpm --filter @zoeskoul/zoehosting test --maxWorkers=2
pnpm --filter @zoeskoul/zoestorage test --maxWorkers=2
pnpm --filter @zoeskoul/zoebuild exec vitest run --root ../.. packages/hosting-core/src packages/hosting-client/src --maxWorkers=2
pnpm --filter @zoeskoul/zoebuild exec vitest run --root ../.. packages/platform-server/src/projects/standaloneDatabaseCoordinator.test.ts packages/platform-server/src/projects/standaloneDatabaseLifecycle.test.ts packages/platform-server/src/projects/standaloneDatabaseControlPlane.test.ts packages/platform-server/src/projects/standaloneVerificationDatabase.test.ts --maxWorkers=2
pnpm --filter @zoeskoul/zoebuild exec vitest run --root ../.. packages/build-executor-contracts/src packages/build-preparation/src packages/build-application/src packages/storage-client/src packages/storage-core/src packages/app-config/src --maxWorkers=2
pnpm --filter @zoeskoul/zoebuild exec vitest run --config vitest.config.ts --exclude '**/*.acceptance.test.ts' --maxWorkers=2
node --test zoe-infra/hosts/zoebuild/ingress-signer/*.test.mjs apps/zoebuild/scripts/zoebuild-hosted-renewal-service.test.cjs apps/zoebuild/scripts/zoebuild-worker-platform-identity.test.cjs apps/zoebuild/scripts/zoebuild-private-authority-drain.test.cjs scripts/check-zoebuild-hosting-policy.test.mjs
python3 -B scripts/ci/test-select-production-images.py
python3 -B scripts/ci/test-storage-candidate.py
(cd zoe-infra/hosts/zoebuild/production/deployment/ && python3 -B -m unittest hosting_transition_test hosting_companions_test storage_release_test release_candidate_review_test renewal_compatibility_test renewal_coordinator_test coordinated_activation_test)
(cd zoe-infra/production && python3 -B -m unittest housekeeper_test legacy_writer_guard_test)
pnpm --filter @zoeskoul/accounts test --maxWorkers=2
pnpm --filter @zoeskoul/payment test --maxWorkers=2
pnpm --filter @zoeskoul/zoeai test --maxWorkers=2
pnpm --filter @zoeskoul/zoemail test --maxWorkers=2
pnpm --filter @zoeskoul/runner test --maxWorkers=2
python3 -B scripts/zoehosting/authority-rehearsal.py
node scripts/run-isolated-billing-postgres.mjs --fresh-local --pg-bin="$ZOE_POSTGRES_BIN" packages/platform-server/src/billing/platformBuilderPaidPeriod.test.ts apps/zoebuild/src/lib/build/hostedCustomDomainPairs.postgres.acceptance.test.ts apps/zoebuild/src/lib/build/hostedRenewalPrivileges.postgres.acceptance.test.ts
bash scripts/zoehosting/rehearse.sh
bash scripts/zoehosting/context.sh
(export DATABASE_URL=postgresql://placeholder:placeholder@127.0.0.1:5432/placeholder NEXT_TELEMETRY_DISABLED=1; pnpm --filter @zoeskoul/zoebuild build)
echo ZOEHOSTING_LOCAL_CHECKS_COMPLETE=YES
