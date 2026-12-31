> Historical context from the earlier extraction. See the [current implementation report](implementation.md), [security review](security.md) and [release and recovery runbook](release-recovery.md) for this candidate.

# Local evidence

Intel macOS, Node 23.11.0, pnpm 10.33.0, Python 3.14.6, Homebrew PostgreSQL 18.3 and standalone Compose 2.38.2. Tests ran under a normal user. The baseline is 65c030be59c40f4c63b11bd0d7a79243e05830af. Results are accumulated across the feature commits. Affected suites were rerun after fixes. The release manifest and history identify the final source. No full production build was run.

## Selected test results

| Suite | Passed | Failed | Skipped |
|---|---:|---:|---:|
| ZoeHosting | 9 | 0 | 0 |
| ZoeStorage | 34 | 0 | 0 |
| ZoeBuild focused routes and hosting | 470 | 0 | 0 |
| Shared contracts and Build packages | 401 | 0 | 0 |
| PostgreSQL paid periods and hosting | 28 | 0 | 0 |
| Signer, renewal, identity and policy | 47 | 0 | 0 |
| Deployment and release controllers | 137 | 0 | 0 |
| Housekeeper and legacy writer guard | 123 | 0 | 0 |
| CI selection | 11 | 0 | 0 |
| CI provenance | 3 | 0 | 0 |
| Accounts | 92 | 0 | 0 |
| Payments | 145 | 0 | 23 |
| ZoeAI | 42 | 0 | 39 |
| ZoeMail | 127 | 0 | 23 |
| Runner | 1837 | 0 | 1 |
| **Total** | **3506** | **0** | **86** |

The total is the final result of each named selection, excluding repeated runs, compilation, probes, migration steps and benchmarks. No separately reported environment-blocked cases within these runs. The 86 skipped cases remain skips. Six external qualification groups listed below were not executed. Their case totals are unknown. Prior failures in the isolated build, concurrency probe and missing runner declarations are documented separately. No failing tests were removed from the selected suites. The full unrelated Learning, Student and Teacher test sets were not run.

## Reproduction from repository root

Use a clean checkout, a populated pnpm cache for offline steps and no production environment. Only the rehearsal scripts create local clusters. Use an unused loopback port 58439 and port 8079. The first install was on the initial worktree. The later frozen install checked the updated importer records. An offline lockfile regeneration attempt lacked package metadata. Importers were derived from existing workspace resolutions and checked by the frozen installation.

```sh
pnpm install --frozen-lockfile
pnpm install --offline --frozen-lockfile --ignore-scripts
export DATABASE_URL=postgresql://placeholder:placeholder@127.0.0.1:5432/placeholder; pnpm --filter @zoeskoul/db exec prisma generate && pnpm --filter '@zoeskoul/zoebuild^...' --filter '@zoeskoul/db...' --filter '@zoeskoul/curriculum-registry...' --filter '@zoeskoul/curriculum-runtime...' --fail-if-no-match run --if-present build
pnpm --filter @zoeskoul/pty-auth build
pnpm --filter @zoeskoul/zoehosting --filter @zoeskoul/zoestorage --filter @zoeskoul/storage-client --filter @zoeskoul/zoebuild --filter @zoeskoul/hosting-client --filter @zoeskoul/hosting-core --no-bail typecheck
pnpm --filter @zoeskoul/zoebuild check:boundary
pnpm --filter @zoeskoul/zoehosting --filter @zoeskoul/zoestorage --no-bail test
pnpm --filter @zoeskoul/zoebuild exec vitest run --config vitest.config.ts apps/zoebuild/src/lib/build/hosted apps/zoebuild/src/lib/build/cloudflareCustom apps/zoebuild/src/lib/build/privatePublish apps/zoebuild/src/lib/build/verifiedHosted apps/zoebuild/src/lib/build/zoeMinimalChatRevision apps/zoebuild/src/app/api/build/projects --exclude '**/*.acceptance.test.ts' --maxWorkers=2
pnpm --filter @zoeskoul/zoebuild exec vitest run --root ../.. packages/build-executor-contracts/src packages/build-preparation/src packages/build-application/src packages/storage-client/src packages/storage-core/src packages/app-config/src --maxWorkers=2
node --test zoe-infra/hosts/zoebuild/ingress-signer/*.test.mjs apps/zoebuild/scripts/zoebuild-hosted-renewal-service.test.cjs apps/zoebuild/scripts/zoebuild-worker-platform-identity.test.cjs scripts/check-zoebuild-hosting-policy.test.mjs
(cd zoe-infra/hosts/zoebuild/production/deployment/ && python3 -B -m unittest hosting_companions_test storage_release_test release_candidate_review_test renewal_compatibility_test renewal_coordinator_test coordinated_activation_test)
(cd zoe-infra/production && python3 -B -m unittest housekeeper_test legacy_writer_guard_test)
python3 -B scripts/ci/test-select-production-images.py
python3 -B scripts/ci/test-storage-candidate.py
for app in zoeai accounts payment zoemail runner; do pnpm --filter "@zoeskoul/$app" test --maxWorkers=2 > "/private/tmp/zh-$app.log" 2>&1; tail -6 "/private/tmp/zh-$app.log"; done
pnpm --filter @zoeskoul/runner test --maxWorkers=2
node scripts/run-isolated-billing-postgres.mjs --fresh-local --pg-bin=/usr/local/opt/postgresql@18/bin packages/platform-server/src/billing/platformBuilderPaidPeriod.test.ts apps/zoebuild/src/lib/build/hostedCustomDomainPairs.postgres.acceptance.test.ts apps/zoebuild/src/lib/build/hostedRenewalPrivileges.postgres.acceptance.test.ts
shasum -a 256 -c docs/zoehosting/migrations.sha256
shasum -a 256 -c docs/zoehosting/combined.sha256
bash scripts/zoehosting/rehearse.sh
bash scripts/zoehosting/context.sh
mkdir -p .cache/hosting-compose
touch .cache/hosting-compose/api.env .cache/hosting-compose/worker.env
sed "s|/etc/zoehosting/|$PWD/.cache/hosting-compose/|g" zoe-infra/hosts/zoehosting/compose.yml > .cache/hosting-compose/compose.yml
HOSTING_IMAGE=ghcr.io/jhector1/zoeskoul-zoehosting@sha256:$(printf '0%.0s' {1..64}) STORAGE_NETWORK=private-services /usr/local/lib/docker/cli-plugins/docker-compose -f .cache/hosting-compose/compose.yml config --no-env-resolution --format json >.cache/hosting-compose/model.json
```

Six package typechecks, shared compilation and the Build boundary script passed. The boundary script checks its existing excluded products. It does not prove absence of Build↔Hosting imports. The initial Runner run encountered missing compiled pty-auth declarations. Building that package resolved those failures. The isolated Hosting fixture created by context.sh installs a frozen, filtered dependency graph from git archive, generates Prisma and imports the API, service and worker without relying on the working tree's built packages. Compose used empty fixture env files, synthetic digests and substituted mount roots. Its normalized model with /etc/zoehosting restored is the deployment test fixture. Neither result constitutes an image boot.

## PostgreSQL, protocol and recovery

* [Historical](migrations.sha256) covers all 219 original migration files. [Combined](combined.sha256) includes one new migration, 20270102000000_zoehosting_nonce, SHA-256 8058e5ccd58018d629e4f50fb4eae11f58c2a7c4652535a89045dd4270f80961. The manifest SHA-256 values are 0f5cc8c8d3571171490a0bed153aeb2afa8949d917a3b78fdb28540f802ddcfd and 0351bfcbab0a474f972c8ad66bfa8a3f04c7eab80ad4d0da524c7b3fcba33fdd respectively.
* The canonical fresh bootstrap replayed 220 migrations in a new SCRAM-protected local cluster, including the repository's historical precondition reconciliation. Prisma found no schema difference, repeated deployment had no pending changes and all 220 migration names and checksums matched. The cluster stopped after the run. The separate isolated paid-period and hosting suites passed 26 and 2 cases.
* The probe seeds a synthetic admin owner and a signed TanStack workspace. It runs a separate HTTP process under zoehosting_api, checks read-only readiness, modified body refusal, duplicate and post-restart nonce refusal, wrong owner, stale source, history, paired admission, wrong operation, queued cancellation and repeated cancellation. Real DB state is read after each pair. This does not dispatch customer code. The pg driver warned about concurrent client.query use before pg 9. Review the adapter before a major driver upgrade.
* Storage tests include loopback HTTP, immutable frames, source revocation, corruption, bounded streams and lost acknowledgement using fixture backing services. Domain tests exercise conditional reconciliation and provider doubles. Signer and renewal tests are local. The four-generation companion test uses simulated Docker and Housekeeper calls and real local journal writes. Separate Housekeeper tests cover canonical retention and legacy refusal. A previous digest in a simulated receipt is not proof of a usable live rollback.

## Measurements

Each time column is median / p95 / p99 in milliseconds, nearest rank. Lower is faster.

| Workload | Baseline | Candidate |
|---|---:|---:|
| 500 admission transactions per implementation | 19.26 / 39.74 / 52.36 | 19.00 / 36.10 / 52.32 |
| 200 batches of 1,000 domain policy evaluations | 2.74 / 3.97 / 5.59 | 2.68 / 3.70 / 4.59 |
| 100 in-memory 4 MiB verified streams | 16.67 / 38.25 / 47.78 | 15.66 / 30.61 / 38.86 |
| 100 paired private admissions at concurrency two | unavailable | 34.83 / 57.72 / 81.24 |
| 100 signed denied requests at concurrency four | unavailable | 11.69 / 20.49 / 42.41 |

The admission benchmark alternates baseline Build source from git archive and the candidate against the same database, dependencies and owner. It warms up five iterations, cancels after every write and measures the enqueue call alone. A preliminary 100-sample result had p99 41.77 versus 57.89. The larger sample did not reproduce the difference. Combined process CPU was 14.84 seconds user and 2.19 seconds system with 417,500 KiB peak RSS. This does not compare resource cost of two separately deployed stacks.

Each pair of fresh signed requests received two 202 responses and exactly one queued command. Including a database check and cancellation, the harness sustained 19.78 cycles/s. Three API-role connections were observed at the end, including the probe. This is neither peak pool occupancy nor completed deployment throughput. Private admission and the in-process benchmark have different work and concurrency.

The microbenchmarks use the same shared Storage verifier and local bytes. Estimated throughput at median duration was 240 versus 255 MiB/s. CPU user/system was 2.26/0.34 versus 2.18/0.32 seconds and peak RSS 149,452 versus 142,300 KiB. [Initial baseline](baseline.json) was taken during other work. The comparison uses [baseline repeat](baseline-repeat.json) and [candidate](candidate.json) in succession. Reproduce after the shared build with the following commands.

```sh
fixture=$(mktemp -d "$PWD/.cache/hosting-micro.XXXXXXXX")
git archive 65c030be59c40f4c63b11bd0d7a79243e05830af apps/zoebuild/src/lib apps/zoebuild/package.json apps/zoebuild/tsconfig.json | tar -xf - -C "$fixture"
ln -s "$PWD/apps/zoebuild/node_modules" "$fixture/apps/zoebuild/node_modules"
ln -s "$PWD/packages" "$fixture/packages"
mkdir -p "$fixture/scripts/zoehosting"
cp scripts/zoehosting/measure.ts "$fixture/scripts/zoehosting/"
packages/db/node_modules/.bin/tsx "$fixture/scripts/zoehosting/measure.ts" >docs/zoehosting/baseline-repeat.json
packages/db/node_modules/.bin/tsx scripts/zoehosting/measure.ts >docs/zoehosting/candidate.json
```

The measurements do not establish public performance parity. Live provider latency, DNS propagation, activation, publication status polling, IDE, HMR, generation, preview and public page latency need representative staging runs. No timeout or capacity increase was used to resolve the concurrency failure.

## Six outstanding external qualification groups

1. Linux Docker Engine, image build, real private binding, worker health and independent restarts. The standalone Compose binary is present, the engine socket was unavailable.
2. Clean integrated main, GitHub Actions and GHCR digest provenance, displacement availability and registry failure.
3. Live isolated Storage and R2 credentials, authorized multipart transport, outage and recovery.
4. Staging DNS, TLS issuance and expiry, existing Caddy routing, ingress signer and independent renewal continuity.
5. Real Runner, gateway, application PostgreSQL and runtime activation, customer migration failure and recovery, under measured foreground traffic.
6. Controlled multi-host enrollment, drain, four live generations, interrupted pull, rollback, forward recovery and retention on real Docker dependencies.

These are additional to the source gaps in [the review](review.md).
