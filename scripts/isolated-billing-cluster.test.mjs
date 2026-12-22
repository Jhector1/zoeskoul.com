import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { parseFreshBillingArgs, freshBillingTests, freshHostedDomainTest, freshHostedRenewalTest, freshManagedBinaryTests, managedBinaryTestEnv, verifyManagedBinaryReport, freshBillingEnv, loopbackPortFree,
  selectDisposablePort, prepareDisposableCluster, disposablePorts } from './isolated-billing-cluster.mjs';

test('fresh mode selects the two canonical tests and strictly validates its options', () => {
  assert.deepEqual(parseFreshBillingArgs([]).testFiles, freshBillingTests);
  assert.deepEqual(parseFreshBillingArgs([freshBillingTests[1],freshHostedDomainTest]).testFiles,[freshBillingTests[1],freshHostedDomainTest]);
  assert.deepEqual(parseFreshBillingArgs([freshBillingTests[1],freshHostedRenewalTest]).testFiles,[freshBillingTests[1],freshHostedRenewalTest]);
  assert.throws(()=>parseFreshBillingArgs([freshHostedRenewalTest]),/ISOLATED_BILLING_/);
  assert.throws(()=>parseFreshBillingArgs([freshBillingTests[1],freshHostedRenewalTest,freshHostedRenewalTest]),/ISOLATED_BILLING_/);
  assert.throws(()=>parseFreshBillingArgs([freshHostedDomainTest]),/ISOLATED_BILLING_/);
  assert.throws(()=>parseFreshBillingArgs([freshBillingTests[1],freshHostedDomainTest,freshHostedDomainTest]),/ISOLATED_BILLING_/);
  assert.equal(parseFreshBillingArgs(['--port=55439', '--pg-bin=/usr/local/opt/postgresql@18/bin']).port, 55439);
  for (const args of [['--port=55432'], ['--port=5432'], ['--port=55440'], ['--pg-bin=relative'],
    ['--port=55433', '--port=55434'], ['--schema-snapshot'], ['--maxWorkers=2'], [freshBillingTests[0]],
    [freshBillingTests[1], freshBillingTests[1]], ['packages/platform-server/src/projects/standaloneProductionDatabase.postgres.test.ts']]) {
    assert.throws(() => parseFreshBillingArgs(args), /ISOLATED_BILLING_/);
  }
});
test('auto selection skips occupied ports, explicit selection never falls back', async () => {
  const checked = [];
  const probe = async p => { checked.push(p); return p === 55435; };
  assert.equal(await selectDisposablePort(undefined, probe, () => {}), 55435);
  assert.deepEqual(checked, [55433, 55434, 55435]);
  checked.length = 0;
  await assert.rejects(selectDisposablePort(55434, probe, () => {}), /NO_FREE/);
  assert.deepEqual(checked, [55434]);
  await assert.rejects(selectDisposablePort(5432, probe), /PORT_INVALID/);
  await assert.rejects(selectDisposablePort(undefined, async () => false, () => {}), /NO_FREE/);
  await assert.rejects(selectDisposablePort(undefined, async () => { throw Error('EACCES'); }), /EACCES/);
  assert.equal(disposablePorts.length, 7);
});
test('actual loopback socket detects occupied port without connecting to it', async () => {
  const server = createServer(() => assert.fail('probe must not connect'));
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port;
  try { assert.equal(await loopbackPortFree(port), false); }
  finally { await new Promise(resolve => server.close(resolve)); }
  assert.equal(await loopbackPortFree(port), true);
});
test('inherited database and marker settings are excluded', () => {
  assert.deepEqual(freshBillingEnv({ PATH: '/bin', NODE_ENV: 'development', DATABASE_URL: 'foreign', WEB_DATABASE_URL: 'foreign',
    ADMIN_DATABASE_URL: 'foreign', DIRECT_URL: 'foreign', SHADOW_DATABASE_URL: 'foreign', PGOPTIONS: 'foreign',
    PGSERVICE: 'foreign', PGPASSWORD: 'foreign', RESOURCE_PG_TEST_NONCE: 'foreign', AI4B4E2E_TEST_NONCE: 'foreign', AI4B4E2E_CONFIRM: 'EPHEMERAL_ONLY' }), { PATH: '/bin', NODE_ENV: 'development' });
});
test('production environment refuses cluster preparation before commands', () => {
  assert.throws(() => prepareDisposableCluster({}, { NODE_ENV: 'production' }, () => assert.fail('must not spawn')), /PRODUCTION_ENV_REFUSED/);
});
const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
function mockLifecycle(failStart = false) {
  let active = false;
  const calls = [];
  const cluster = prepareDisposableCluster({}, { NODE_ENV: 'test', PGPASSWORD: 'foreign' }, (name, args, options) => {
    assert.equal(options.env.PGPASSWORD, undefined);
    calls.push([name, args]);
    if (args[0] === '--version') return { status: 0, stdout: `${name} (PostgreSQL) 18.3` };
    if (name === 'initdb') {
      mkdirSync(args[1]);
      assert.ok(existsSync(args.find(arg => arg.startsWith('--pwfile=')).slice(9)));
      return { status: 0 };
    }
    if (args.at(-1) === 'start') { assert.match(args[args.indexOf('-o')+1], /-h 127\.0\.0\.1 -p 55435 -k ''/); active = !failStart; return { status: failStart ? 1 : 0 }; }
    if (args.at(-1) === 'stop') { assert.equal(active, true); active = false; return { status: 0 }; }
    if (args.at(-1) === 'status') return { status: active ? 0 : 3 };
    assert.fail('unexpected command');
  });
  return { cluster, calls };
}
test('owned cluster lifecycle, unique nonce, identity and cleanup (mocked executables)', { skip: asRoot }, () => {
  const { cluster, calls } = mockLifecycle();
  try {
    const url = cluster.start(55435);
    assert.equal(url.hostname, '127.0.0.1'); assert.equal(url.port, '55435'); assert.equal(url.pathname, '/postgres');
    assert.match(cluster.nonce, /^[a-f0-9]{32}$/); assert.match(url.password, /^[a-f0-9]{64}$/);
    assert.doesNotMatch(JSON.stringify(calls), new RegExp(url.password));
    assert.equal(existsSync(`${cluster.work}/password`), false);
    cluster.verifyDirectory(cluster.data);
    assert.throws(() => cluster.verifyDirectory(cluster.work), /IDENTITY_INVALID/);
    cluster.close(true);
    assert.equal(existsSync(cluster.work), false);
    assert.equal(calls.filter(([, args]) => args.at(-1) === 'stop').length, 1);
    for (const [, args] of calls.filter(([, args]) => args[0] === '-D')) assert.equal(args[1], cluster.data);
  } finally { rmSync(cluster.work, { recursive: true, force: true }); }
});
test('bind/start failure never stops an unrelated process or claims success (mocked executables)', { skip: asRoot }, () => {
  const { cluster, calls } = mockLifecycle(true);
  try {
    assert.throws(() => cluster.start(55435), /PG_CTL_FAILED/);
    cluster.close(false);
    assert.equal(calls.some(([, args]) => args.at(-1) === 'stop'), false);
    assert.equal(existsSync(cluster.work), true);
    assert.equal(existsSync(`${cluster.work}/password`), false);
  } finally { rmSync(cluster.work, { recursive: true, force: true }); }
});

test('managed binary mode selects only both guarded suites without altering billing mode', () => {
  const options = parseFreshBillingArgs(['--managed-binary', '--port=55433']);
  assert.equal(options.managedBinary, true);
  assert.deepEqual(options.testFiles, freshManagedBinaryTests);
  assert.equal(parseFreshBillingArgs([]).managedBinary, false);
  for (const args of [['--managed-binary', '--managed-binary'],
    ['--managed-binary', freshBillingTests[1]], [freshManagedBinaryTests[0]],
    ['--managed-binary', freshHostedDomainTest], ['--managed-binary', '--port=55432']]) {
    assert.throws(() => parseFreshBillingArgs(args), /ISOLATED_BILLING_/);
  }
});
test('managed binary environment requires the exact disposable database, port and nonce', () => {
  const db = 'zoebuild_ai4b4e2e_test_abcdef012345';
  const nonce = 'a'.repeat(32);
  assert.deepEqual(managedBinaryTestEnv(db, '55433', nonce), {
    AI4B4E2E_TEST_DATABASE_NAME: db, AI4B4E2E_TEST_PORT: '55433',
    AI4B4E2E_TEST_NONCE: nonce, AI4B4E2E_CONFIRM: 'EPHEMERAL_ONLY',
  });
  for (const args of [['learnoir_db', '55433', nonce], [db, '55432', nonce], [db, '55433', 'invalid']]) {
    assert.throws(() => managedBinaryTestEnv(...args), /GUARD_INVALID/);
  }
});
test('managed binary report refuses skipped, absent or unexpected tests', () => {
  const report = { success: true, numPendingTests: 0, numTodoTests: 0, numFailedTests: 0,
    numPassedTests: 2, numTotalTests: 2, testResults: freshManagedBinaryTests.map(name => ({
      name, status: 'passed', assertionResults: [{ status: 'passed' }],
    })) };
  assert.equal(verifyManagedBinaryReport(report, '/repo'), 2);
  for (const mutate of [r => { r.numPendingTests = 1; }, r => { r.testResults.pop(); },
    r => { r.testResults[0].assertionResults[0].status = 'pending'; },
    r => { r.testResults[0].name = 'unrelated.test.ts'; }, r => { r.numPassedTests = 1; },
    r => { r.testResults[0].assertionResults = []; }]) {
    const invalid = structuredClone(report); mutate(invalid);
    assert.throws(() => verifyManagedBinaryReport(invalid, '/repo'), /REPORT_INVALID/);
  }
});
