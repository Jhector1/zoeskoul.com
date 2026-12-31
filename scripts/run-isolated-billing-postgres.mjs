import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { mkdtempSync, openSync, closeSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { freeReadback, disposablePorts, freshBillingEnv, freshHostedDomainTest, freshHostedRenewalTest, freshManagedBinaryTests, managedBinaryTestEnv, verifyManagedBinaryReport, loopbackPortFree, parseFreshBillingArgs, prepareDisposableCluster, selectDisposablePort } from './isolated-billing-cluster.mjs';

// Keep the existing local development mode and add a separately guarded fresh
// cluster mode. Neither mode ever runs write-bearing tests on the base DB.
const root = fileURLToPath(new URL('../', import.meta.url));
const postgresPolicy = createRequire(import.meta.url)('../packages/app-config/postgres-policy.json');
const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--check-ports') {
  for (const port of disposablePorts) console.log(`ISOLATED_BILLING_PORT=${port} ${await loopbackPortFree(port) ? 'AVAILABLE' : 'OCCUPIED'}`);
  process.exit(0);
}
const fresh = args[0] === '--fresh-local';
const freshOptions = fresh ? parseFreshBillingArgs(args.slice(1)) : undefined;
const managedBinary = fresh && freshOptions.managedBinary;
const schemaSnapshot = !fresh && args[0] === '--schema-snapshot';
const tutoringOrderRehearsal = fresh || args[0] === '--rehearse-tutoring-index-order';
const testFiles = fresh ? freshOptions.testFiles : schemaSnapshot || tutoringOrderRehearsal ? args.slice(1) : args;
if (!testFiles.length || testFiles.some(x => !/^packages\/platform-server\/src\/billing\/[A-Za-z0-9_.-]+\.test\.ts$/.test(x) && x !== "packages/platform-server/src/projects/standaloneProductionDatabase.postgres.test.ts" && !(fresh && [freshHostedDomainTest,freshHostedRenewalTest,freeReadback].includes(x)) && !(managedBinary && freshManagedBinaryTests.includes(x)))) {
  throw new Error('ISOLATED_BILLING_TEST_PATH_REQUIRED');
}
if (process.env.NODE_ENV === 'production') throw Error('ISOLATED_BILLING_PRODUCTION_ENV_REFUSED');
if (fresh) {
  const clean = freshBillingEnv(process.env);
  for (const key of Object.keys(process.env)) if (!(key in clean)) delete process.env[key];
}
const requireDb = createRequire(resolve(root, 'packages/db/package.json'));
const { Client } = requireDb('pg');
const allowed = new Set(['schema', 'sslmode', 'connection_limit', 'pool_timeout', 'connect_timeout']);
const database = managedBinary
  ? `zoebuild_ai4b4e2e_test_${randomBytes(6).toString('hex')}`
  : `zoe_billing_accept_${randomBytes(12).toString('hex')}`;
const quoted = `"${database}"`;
let base, scratch, env, control, cluster;
let created = false;
let failure;
let interrupted = false;
const interrupt = () => { interrupted = true; };
function ensureNotInterrupted() { if (interrupted) throw Error('ISOLATED_BILLING_INTERRUPTED'); }
function run(args) {
  ensureNotInterrupted();
  const child = spawnSync('pnpm', args, { cwd: root, env, stdio: 'inherit' });
  if (child.error || child.status !== 0) throw new Error(`ISOLATED_BILLING_COMMAND_FAILED: ${args.join(' ')}`);
}
function verifyPrismaTarget(expected, targetEnv, statuses) {
  ensureNotInterrupted();
  const probe = spawnSync('pnpm', ['--dir', 'packages/db', 'exec', 'prisma', 'migrate', 'status', '--schema', 'prisma/schema.prisma'],
    { cwd: root, env: targetEnv, encoding: 'utf8' });
  const output = `${probe.stdout ?? ''}\n${probe.stderr ?? ''}`;
  const targets = [...output.matchAll(/Datasource "db": PostgreSQL database "([^"]+)", schema "([^"]+)" at "([^"]+)"/g)];
  if (probe.error || !statuses.includes(probe.status) || !targets.length ||
      targets.some(([, db, schema, host]) => db !== expected || schema !== 'public' ||
        !['localhost', '127.0.0.1', '[::1]'].map(address => `${address}:${base.port}`).includes(host))) {
    throw new Error('ISOLATED_BILLING_PRISMA_TARGET_UNVERIFIED');
  }
}
function libpqEnv(db) {
  // Do not inherit libpq service, options, or other target overrides.
  return { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PG'))),
    PGHOST: base.hostname.replace(/^\[|\]$/g, ''), PGPORT: base.port,
    PGUSER: decodeURIComponent(base.username), PGPASSWORD: decodeURIComponent(base.password),
    PGDATABASE: db, PGSSLMODE: base.searchParams.get('sslmode') ?? 'prefer', PGCONNECT_TIMEOUT: '10' };
}
function checkedPg(command, args, target, stdio) {
  ensureNotInterrupted();
  const result = spawnSync(command, args, { cwd: root, env: libpqEnv(target), stdio });
  if (result.error || result.status !== 0) throw new Error(`ISOLATED_BILLING_${command.toUpperCase()}_FAILED`);
}
// One explicitly selected, evidence-bound historical replay rehearsal. Never
// run migrate resolve against the application DB or an existing scratch DB.
const prematureMigration = '20260724045456_production_hardeing';
const creationMigration = '20260724050000_tutoring_production_hardening';
const correctionMigration = '20260724050100_fix_tutoring_document_index_order';
const oldIndex = 'TutoringSessionDocument_sessionId_ownerKey_moduleKey_cardKey_to';
const finalIndex = 'TutoringSessionDocument_sessionId_ownerKey_moduleKey_cardKe_key';
const originalIndex = 'TutoringSessionDocument_sessionId_moduleKey_cardKey_toolId_key';
function migrationBytes(name) {
  return readFileSync(resolve(root, 'packages/db/prisma/migrations', name, 'migration.sql'));
}
async function rehearseTutoringIndexOrder() {
  if (!created || scratch.pathname !== `/${database}`) throw Error('TUTORING_REPLAY_TARGET_INVALID');
  const sql = migrationBytes(prematureMigration);
  const expected = `-- RenameIndex\nALTER INDEX "${oldIndex}" RENAME TO "${finalIndex}";`;
  const normalized = value => value.toString().replace(/\r\n/g, '\n').trim();
  if (normalized(sql) !== expected ||
      !normalized(migrationBytes(creationMigration)).includes(`CREATE UNIQUE INDEX "${oldIndex}olId_key"`) ||
      !normalized(migrationBytes(correctionMigration)).includes(`ALTER INDEX "${oldIndex}"`) ||
      !normalized(migrationBytes(correctionMigration)).includes(`RENAME TO "${finalIndex}"`)) {
    throw Error('TUTORING_REPLAY_SOURCE_CHANGED');
  }
  const deploy = ['--dir', 'packages/db', 'exec', 'prisma', 'migrate', 'deploy', '--schema', 'prisma/schema.prisma'];
  ensureNotInterrupted();
  const attempt = spawnSync('pnpm', deploy, {cwd:root, env, encoding:'utf8', maxBuffer: 8 * 1024 * 1024});
  const output = `${attempt.stdout ?? ''}\n${attempt.stderr ?? ''}`;
  if (attempt.error || attempt.status !== 1 || !output.includes('P3018') ||
      !output.includes(`Migration name: ${prematureMigration}`) || !output.includes('42P01') ||
      !output.includes(`relation "${oldIndex}" does not exist`)) throw Error('TUTORING_REPLAY_UNEXPECTED_FAILURE');
  const db = new Client({connectionString:scratch.href, connectionTimeoutMillis:10000});
  try {
    await db.connect();
    const {rows:[identity]} = await db.query('SELECT current_database() AS db');
    if (identity?.db !== database) throw Error('TUTORING_REPLAY_TARGET_INVALID');
    const {rows:history} = await db.query('SELECT migration_name, checksum, finished_at, rolled_back_at, applied_steps_count FROM public._prisma_migrations');
    const failed = history.filter(r => !r.finished_at && !r.rolled_back_at);
    if (failed.length !== 1 || failed[0].migration_name !== prematureMigration ||
        failed[0].checksum !== createHash('sha256').update(sql).digest('hex') ||
        failed[0].applied_steps_count !== 0 ||
        history.some(r => [creationMigration, correctionMigration].includes(r.migration_name))) {
      throw Error('TUTORING_REPLAY_HISTORY_UNEXPECTED');
    }
    const {rows:[state]} = await db.query(`SELECT
      to_regclass($1) IS NULL AS old_missing,
      to_regclass($2) IS NULL AS final_missing,
      to_regclass($3) IS NOT NULL AS original_exists,
      NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public'
        AND table_name='TutoringSessionDocument' AND column_name='ownerKey') AS owner_missing`,
      [`public."${oldIndex}"`, `public."${finalIndex}"`, `public."${originalIndex}"`]);
    if (!state?.old_missing || !state.final_missing || !state.original_exists || !state.owner_missing)
      throw Error('TUTORING_REPLAY_PRECONDITIONS_INVALID');
    console.log('TUTORING_HISTORICAL_ORDER_DEFECT=REPRODUCED');
    verifyPrismaTarget(database, env, [1]);
    // The failed statement has no effect here: its index cannot exist until
    // the next migration. The subsequent conditional rename must do the work.
    run(['--dir','packages/db','exec','prisma','migrate','resolve','--applied',prematureMigration,'--schema','prisma/schema.prisma']);
    run(deploy);
    const {rows:[index]} = await db.query(`SELECT i.indisunique AS unique_index, i.indisvalid AS valid_index,
      i.indisready AS ready_index, i.indpred IS NULL AS unfiltered, i.indexprs IS NULL AS ordinary,
      ARRAY(SELECT a.attname::text FROM unnest(i.indkey) WITH ORDINALITY AS k(attnum,ord)
        JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=k.attnum ORDER BY k.ord) AS columns
      FROM pg_index i WHERE i.indexrelid=to_regclass($1)
        AND i.indrelid=to_regclass('public."TutoringSessionDocument"')`, [`public."${finalIndex}"`]);
    const {rows:[post]} = await db.query(`SELECT to_regclass($1) IS NULL AS old_missing,
      to_regclass($2) IS NULL AS original_missing`, [`public."${oldIndex}"`,`public."${originalIndex}"`]);
    const {rows:applied} = await db.query(`SELECT migration_name FROM public._prisma_migrations
      WHERE migration_name=ANY($1::text[]) AND finished_at IS NOT NULL AND rolled_back_at IS NULL`,
      [[prematureMigration, creationMigration, correctionMigration]]);
    if (!index?.unique_index || !index.valid_index || !index.ready_index || !index.unfiltered || !index.ordinary ||
        JSON.stringify(index.columns) !== JSON.stringify(['sessionId','ownerKey','moduleKey','cardKey','toolId']) ||
        !post?.old_missing || !post.original_missing || applied.length !== 3) throw Error('TUTORING_REPLAY_FINAL_INDEX_INVALID');
    console.log('TUTORING_HISTORICAL_ORDER_REHEARSAL=PASS');
    console.log('FRESH_MIGRATION_REPLAY=EXPLICIT_RECONCILIATION_ONLY');
  } finally { await db.end(); }
}
async function restoreSchemaSnapshot() {
  // Only DDL and Prisma migration metadata are copied, never application rows.
  const dir = mkdtempSync(resolve(tmpdir(), 'zoe-billing-schema-'));
  try {
    await control.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    try {
      const { rows: [row] } = await control.query('SELECT pg_export_snapshot() AS snapshot');
      if (!row?.snapshot) throw new Error('ISOLATED_BILLING_SNAPSHOT_UNAVAILABLE');
      const files = [
        ['schema.sql', ['--schema-only']],
        ['migration-history.sql', ['--data-only', '--table=public._prisma_migrations', '--strict-names']],
      ];
      for (const [name, flags] of files) {
        const fd = openSync(resolve(dir, name), 'wx', 0o600);
        try {
          checkedPg('pg_dump', ['--no-owner', '--no-privileges', '--no-password', `--snapshot=${row.snapshot}`, ...flags], 'learnoir_db', ['ignore', fd, 'inherit']);
        } finally { closeSync(fd); }
      }
    } finally { await control.query('ROLLBACK'); }
    for (const name of ['schema.sql', 'migration-history.sql']) {
      checkedPg('psql', ['--no-psqlrc', '--no-password', '--set=ON_ERROR_STOP=1', '--single-transaction', '--file', resolve(dir, name)], database, ['ignore', 'ignore', 'inherit']);
    }
    console.log('ISOLATED_BILLING_SCHEMA_ONLY_RESTORE=PASS');
    console.log('FRESH_MIGRATION_REPLAY=NOT_RUN');
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
// Normal termination and handled failures reach the owned-cluster cleanup.
// An uncatchable SIGKILL or host crash cannot run cleanup; retain its private
// directory path for operator recovery rather than touching another cluster.
process.on('SIGINT', interrupt);
process.on('SIGTERM', interrupt);
try {
  if (fresh) {
    const port = await selectDisposablePort(freshOptions.port);
    ensureNotInterrupted();
    cluster = prepareDisposableCluster(freshOptions);
    base = cluster.start(port);
  } else {
    base = new URL(process.env.DATABASE_URL ?? '');
    if (!['postgres:', 'postgresql:'].includes(base.protocol) ||
        !['localhost', '127.0.0.1', '[::1]'].includes(base.hostname) ||
        base.port !== '55432' || base.pathname !== '/learnoir_db' ||
        (base.searchParams.get('schema') ?? 'public') !== 'public' ||
        [...base.searchParams.keys()].some(k => !allowed.has(k)) || base.hash) {
      throw Error('ISOLATED_BILLING_REFUSED_BASE_URL');
    }
  }
  scratch = new URL(base);
  scratch.pathname = `/${database}`;
  if (managedBinary) scratch.searchParams.set('schema', 'public');
  env = { ...(fresh ? cluster.childEnv : process.env), DATABASE_URL: scratch.href,
    RESOURCE_PG_ACCEPTANCE: fresh ? 'ISOLATED_DISPOSABLE' : 'ISOLATED_LOCAL_55432', RESOURCE_PG_DATABASE: database,
    ...(fresh ? { NODE_ENV: 'test', RESOURCE_PG_TEST_PORT: base.port, RESOURCE_PG_TEST_NONCE: cluster.nonce } : {}),
    ...(managedBinary ? managedBinaryTestEnv(database, base.port, cluster.nonce) : {}) };
  ensureNotInterrupted();
  control = new Client({ connectionString: base.href, connectionTimeoutMillis: 10000 });
  await control.connect();
  const { rows: [identity] } = await control.query(`SELECT current_database() AS db, host(inet_server_addr()) AS addr, inet_server_port() AS port, pg_is_in_recovery() AS replica, current_setting('server_version_num')::int/10000 AS major`);
  if (identity.major !== postgresPolicy.targetMajor) throw Error('ISOLATED_BILLING_SERVER_MAJOR_MISMATCH');
  if (identity.db !== (fresh ? 'postgres' : 'learnoir_db') || !['127.0.0.1', '::1'].includes(identity.addr) || identity.port !== Number(base.port) || identity.replica) {
    throw new Error('ISOLATED_BILLING_REFUSED_SERVER');
  }
  if (fresh) {
    const { rows: [directory] } = await control.query('SHOW data_directory');
    cluster.verifyDirectory(directory?.data_directory);
    console.log('ISOLATED_BILLING_DISPOSABLE_CLUSTER_IDENTITY=PASS');
  }
  console.log('ISOLATED_BILLING_LOCAL_SERVER=PASS');
  if (schemaSnapshot) {
    verifyPrismaTarget('learnoir_db', process.env, [0]);
    console.log('ISOLATED_BILLING_SOURCE_MIGRATION_STATUS=PASS');
  }
  ensureNotInterrupted();
  await control.query(`CREATE DATABASE ${quoted} TEMPLATE template0`);
  created = true;
  console.log(`ISOLATED_BILLING_DATABASE=${database}`);
  // Verify Prisma resolved the same disposable database before allowing writes.
  verifyPrismaTarget(database, env, [0, 1]);
  console.log('ISOLATED_BILLING_PRISMA_TARGET=PASS');
  if (schemaSnapshot) await restoreSchemaSnapshot();
  else if (tutoringOrderRehearsal) await rehearseTutoringIndexOrder();
  else run(['--dir', 'packages/db', 'exec', 'prisma', 'migrate', 'deploy', '--schema', 'prisma/schema.prisma']);
  run(['--dir', 'packages/db', 'exec', 'prisma', 'migrate', 'status', '--schema', 'prisma/schema.prisma']);
  if (fresh) {
    // Reuse the existing real-PG nonce guard; do not widen its port range.
    const db = new Client({ connectionString: scratch.href, connectionTimeoutMillis: 10000 });
    try {
      await db.connect();
      const { rows: [target] } = await db.query(`SELECT current_database() AS db, current_schema() AS schema,
        host(inet_server_addr()) AS addr, inet_server_port() AS port, pg_is_in_recovery() AS replica`);
      const { rows: [directory] } = await db.query('SHOW data_directory');
      cluster.verifyDirectory(directory?.data_directory);
      if (target?.db !== database || target.schema !== 'public' || target.addr !== '127.0.0.1' ||
          target.port !== Number(base.port) || target.replica !== false) throw Error('ISOLATED_BILLING_GUARD_TARGET_INVALID');
      ensureNotInterrupted();
      await db.query('BEGIN');
      await db.query('CREATE TABLE public."__ai4b4e2e_guard" ("nonce" TEXT PRIMARY KEY)');
      await db.query('INSERT INTO public."__ai4b4e2e_guard" ("nonce") VALUES ($1)', [cluster.nonce]);
      await db.query('COMMIT');
      console.log('ISOLATED_BILLING_DISPOSABLE_GUARD=PASS');
    } finally { await db.end(); }
  }
  if (managedBinary) {
    const report = resolve(cluster.work, 'managed-binary-vitest.json');
    run(['--dir', 'apps/zoebuild', 'exec', 'vitest', 'run', '--config', 'vitest.config.ts',
      ...freshManagedBinaryTests, '--maxWorkers=1', '--reporter=default', '--reporter=json', `--outputFile.json=${report}`]);
    const passed = verifyManagedBinaryReport(JSON.parse(readFileSync(report, 'utf8')), root);
    console.log(`ISOLATED_MANAGED_BINARY_TESTS=${passed} PASS (0 skipped)`);
  } else {
    const hostedTests = testFiles.filter(file => [freshHostedDomainTest,freshHostedRenewalTest,freeReadback].includes(file));
    const rootTests = testFiles.filter(file => !hostedTests.includes(file));
    if (rootTests.length) run(['exec', 'vitest', 'run', ...rootTests, ...(fresh ? ['--maxWorkers=1'] : [])]);
    if (fresh && hostedTests.length) run(['--dir', 'apps/zoebuild', 'exec', 'vitest', 'run', '--config', 'vitest.config.ts', ...hostedTests, '--maxWorkers=1']);
  }
  ensureNotInterrupted();
} catch (error) {
  failure = error;
} finally {
  try {
    if (created) {
      // This identifier is generated locally; creation must have succeeded in
      // this process. No arbitrary database names or existing DBs are dropped.
      await control.query(`DROP DATABASE ${quoted}`);
      console.log('ISOLATED_BILLING_DATABASE_DROPPED=PASS');
    }
  } catch (error) {
    console.error(`ISOLATED_BILLING_CLEANUP_FAILED=${database}`);
    failure ??= error;
  } finally {
    try { if (control) await control.end(); }
    catch (error) { failure ??= error; }
    try { if (cluster) cluster.close(!failure && !interrupted); }
    catch (error) {
      console.error(`ISOLATED_BILLING_CLUSTER_CLEANUP_FAILED=${cluster.work}`);
      failure ??= error;
    }
  }
  process.off('SIGINT', interrupt);
  process.off('SIGTERM', interrupt);
}
if (interrupted) failure ??= Error('ISOLATED_BILLING_INTERRUPTED');
if (failure) {
  // Avoid printing database URLs or raw connection configuration.
  const safe = /^(?:ISOLATED_BILLING|TUTORING_REPLAY)_[A-Z0-9_]+$/.test(failure.message ?? '') ? failure.message : failure.code ?? failure.name ?? 'ERROR';
  console.error('ISOLATED_BILLING_ACCEPTANCE=FAIL', safe);
  process.exitCode = 1;
} else {
  console.log('ISOLATED_BILLING_ACCEPTANCE=PASS');
}
