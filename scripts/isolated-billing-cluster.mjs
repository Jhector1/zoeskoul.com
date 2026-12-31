// Disposable local cluster lifecycle for the canonical billing acceptance tool.
// The port range matches platformBuilderPaidPeriod.test.ts's existing nonce guard.
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { accessSync, constants, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
const postgresPolicy = createRequire(import.meta.url)('../packages/app-config/postgres-policy.json');
import { tmpdir } from 'node:os';
import { isAbsolute, resolve } from 'node:path';

export const disposablePorts = Object.freeze([55433, 55434, 55435, 55436, 55437, 55438, 55439]);
export const freshBillingTests = Object.freeze([
  'packages/platform-server/src/billing/platformBuilderCommercialPolicy.test.ts',
  'packages/platform-server/src/billing/platformBuilderPaidPeriod.test.ts',
]);

export const freeReadback='apps/zoebuild/src/lib/billing/v1FreeChatPresentation.acceptance.test.ts';
const additionalBillingTests = [
  freeReadback,
  'packages/platform-server/src/billing/nativeRetainedStorageInventory.postgres.acceptance.test.ts',
  'packages/platform-server/src/billing/platformBuilderCatalog.postgres.acceptance.test.ts',
  'packages/platform-server/src/billing/platformCapabilityPolicy.local.test.ts',
  'packages/platform-server/src/billing/platformResourceLedger.postgres.acceptance.test.ts',
];

export const freshHostedDomainTest = 'apps/zoebuild/src/lib/build/hostedCustomDomainPairs.postgres.acceptance.test.ts';
export const freshHostedRenewalTest = 'apps/zoebuild/src/lib/build/hostedRenewalPrivileges.postgres.acceptance.test.ts';

export const freshManagedBinaryTests = Object.freeze([
  'apps/zoebuild/src/lib/build/managedBinaryApplicationIntegration.test.ts',
  'apps/zoebuild/src/lib/build/managedBinaryPrismaIntegration.test.ts',
]);

export function parseFreshBillingArgs(args) {
  const options = { pgBin: undefined, port: undefined, testFiles: [], managedBinary: false };
  for (const arg of args) {
    if (arg === '--managed-binary' && !options.managedBinary) {
      options.managedBinary = true;
    } else if (arg.startsWith('--pg-bin=')) {
      const path = arg.slice('--pg-bin='.length);
      if (options.pgBin !== undefined || !isAbsolute(path)) throw Error('ISOLATED_BILLING_PG_BIN_INVALID');
      options.pgBin = path;
    } else if (arg.startsWith('--port=')) {
      const port = arg.slice('--port='.length);
      if (options.port !== undefined || !/^5543[3-9]$/.test(port)) throw Error('ISOLATED_BILLING_PORT_INVALID');
      options.port = Number(port);
    } else if ((freshBillingTests.includes(arg) || additionalBillingTests.includes(arg) || arg === freshHostedDomainTest || arg === freshHostedRenewalTest) && !options.testFiles.includes(arg)) {
      options.testFiles.push(arg);
    } else throw Error('ISOLATED_BILLING_FRESH_ARGUMENT_INVALID');
  }
  if (options.managedBinary) {
    // A fixed pair of guarded suites, never arbitrary test paths or mixed modes.
    if (options.testFiles.length) throw Error('ISOLATED_BILLING_MANAGED_BINARY_MIXED_MODE');
    options.testFiles = [...freshManagedBinaryTests];
    return options;
  }
  if (!options.testFiles.length) options.testFiles = [...freshBillingTests];
  if (!options.testFiles.includes(freshBillingTests[1])) throw Error('ISOLATED_BILLING_PAID_PERIOD_TEST_REQUIRED');
  return options;
}

export function freshBillingEnv(environment) {
  // Do not inherit any connection/service override or existing acceptance marker.
  return Object.fromEntries(Object.entries(environment).filter(([key]) =>
    !key.startsWith('PG') && !key.startsWith('RESOURCE_PG_') && !key.startsWith('AI4B4E2E_') &&
    !['DATABASE_URL', 'WEB_DATABASE_URL', 'ADMIN_DATABASE_URL', 'DIRECT_URL', 'SHADOW_DATABASE_URL'].includes(key)));
}

export function managedBinaryTestEnv(database, port, nonce) {
  if (!/^zoebuild_ai4b4e2e_test_[a-f0-9]{12}$/.test(database) ||
      !disposablePorts.includes(Number(port)) || !/^[a-f0-9]{32}$/.test(nonce)) {
    throw Error('ISOLATED_BILLING_MANAGED_BINARY_GUARD_INVALID');
  }
  return { AI4B4E2E_TEST_DATABASE_NAME: database, AI4B4E2E_TEST_PORT: String(port),
    AI4B4E2E_TEST_NONCE: nonce, AI4B4E2E_CONFIRM: 'EPHEMERAL_ONLY' };
}

export function verifyManagedBinaryReport(report, root) {
  const expected = new Set(freshManagedBinaryTests.map(file => resolve(root, file)));
  if (report?.success !== true || !Array.isArray(report.testResults) ||
      report.testResults.length !== expected.size || report.numPendingTests !== 0 ||
      report.numTodoTests !== 0 || report.numFailedTests !== 0) {
    throw Error('ISOLATED_BILLING_MANAGED_BINARY_REPORT_INVALID');
  }
  let passed = 0;
  for (const result of report.testResults) {
    if (typeof result.name !== 'string' || !expected.delete(resolve(root, result.name)) ||
        result.status !== 'passed' || !Array.isArray(result.assertionResults) ||
        !result.assertionResults.length || result.assertionResults.some(test => test.status !== 'passed')) {
      throw Error('ISOLATED_BILLING_MANAGED_BINARY_REPORT_INVALID');
    }
    passed += result.assertionResults.length;
  }
  if (expected.size || passed !== report.numPassedTests || passed !== report.numTotalTests) {
    throw Error('ISOLATED_BILLING_MANAGED_BINARY_REPORT_INVALID');
  }
  return passed;
}

export async function loopbackPortFree(port) {
  return new Promise((resolvePromise, reject) => {
    const server = createServer();
    server.once('error', error => {
      if (error.code === 'EADDRINUSE') resolvePromise(false);
      else reject(error);
    });
    server.listen({ host: '127.0.0.1', port, exclusive: true }, () => {
      server.close(error => error ? reject(error) : resolvePromise(true));
    });
  });
}

export async function selectDisposablePort(explicit, probe = loopbackPortFree, report = console.log) {
  if (explicit !== undefined && !disposablePorts.includes(explicit)) throw Error('ISOLATED_BILLING_PORT_INVALID');
  for (const port of explicit === undefined ? disposablePorts : [explicit]) {
    const free = await probe(port);
    report(`ISOLATED_BILLING_PORT=${port} ${free ? 'AVAILABLE' : 'OCCUPIED'}`);
    if (free) return port;
  }
  throw Error('ISOLATED_BILLING_NO_FREE_DISPOSABLE_PORT');
}

export function prepareDisposableCluster(options, environment = process.env, execute = spawnSync) {
  if (environment.NODE_ENV === 'production') throw Error('ISOLATED_BILLING_PRODUCTION_ENV_REFUSED');
  if (typeof process.getuid === 'function' && process.getuid() === 0) throw Error('ISOLATED_BILLING_ROOT_REFUSED');
  const childEnv = freshBillingEnv(environment);
  const pgBin = options.pgBin ?? environment.ZOE_POSTGRES_BIN;
  if (pgBin !== undefined && !isAbsolute(pgBin)) throw Error('ISOLATED_BILLING_PG_BIN_INVALID');
  const command = name => pgBin ? resolve(pgBin, name) : name;
  if (pgBin) childEnv.PATH = `${pgBin}:${childEnv.PATH ?? ''}`;
  let major;
  for (const binary of postgresPolicy.requiredLocalTools) {
    if (pgBin) accessSync(command(binary), constants.X_OK);
    const version = execute(command(binary), ['--version'], { env: childEnv, encoding: 'utf8' });
    const match = /\(PostgreSQL\) ([0-9]+)\./.exec(version.stdout ?? '');
    if (version.error || version.status !== 0 || !match || Number(match[1]) !== postgresPolicy.targetMajor)
      throw Error(`ISOLATED_BILLING_PG_BINARY_REQUIRED_${binary}`);
    if (major !== undefined && major !== match[1]) throw Error('ISOLATED_BILLING_PG_MAJOR_MISMATCH');
    major = match[1];
  }
  const work = mkdtempSync(resolve(tmpdir(), 'zoe-billing-pg-'));
  const data = resolve(work, 'data');
  const passwordFile = resolve(work, 'password');
  const password = randomBytes(32).toString('hex');
  const nonce = randomBytes(16).toString('hex');
  let startedAttempt = false;
  function pg(name, args, stdio = 'inherit') {
    return execute(command(name), args, { env: childEnv, stdio });
  }
  function checked(name, args) {
    const result = pg(name, args);
    if (result.error || result.status !== 0) throw Error(`ISOLATED_BILLING_${name.toUpperCase()}_FAILED`);
  }
  return {
    work, data, nonce, childEnv,
    start(port) {
      if (!disposablePorts.includes(port) || startedAttempt) throw Error('ISOLATED_BILLING_CLUSTER_START_INVALID');
      console.log(`ISOLATED_BILLING_CLUSTER_DIRECTORY=${work}`);
      writeFileSync(passwordFile, `${password}\n`, { flag: 'wx', mode: 0o600 });
      try {
        checked('initdb', ['-D', data, '-U', 'zoe_acceptance', '--encoding=UTF8', '--locale=C',
          '--auth-local=scram-sha-256', '--auth-host=scram-sha-256', `--pwfile=${passwordFile}`]);
      } finally { rmSync(passwordFile, { force: true }); }
      // Binding is authoritative: the earlier probe is not a reservation.
      // A concurrent bind fails closed; never connect to the occupying server.
      // No Unix sockets are needed; this also avoids macOS socket-path limits.
      startedAttempt = true;
      checked('pg_ctl', ['-D', data, '-l', resolve(work, 'postgres.log'), '-o',
        `-h 127.0.0.1 -p ${port} -k ''`, '-w', 'start']);
      return new URL(`postgresql://zoe_acceptance:${password}@127.0.0.1:${port}/postgres`);
    },
    verifyDirectory(actual) {
      if (typeof actual !== 'string' || realpathSync(actual) !== realpathSync(data))
        throw Error('ISOLATED_BILLING_CLUSTER_IDENTITY_INVALID');
    },
    close(success) {
      if (startedAttempt) {
        const status = pg('pg_ctl', ['-D', data, 'status'], 'ignore');
        if (status.error || ![0, 3].includes(status.status)) throw Error('ISOLATED_BILLING_CLUSTER_STATUS_UNKNOWN');
        if (status.status === 0) checked('pg_ctl', ['-D', data, '-m', 'fast', '-w', 'stop']);
        const stopped = pg('pg_ctl', ['-D', data, 'status'], 'ignore');
        if (stopped.error || stopped.status !== 3) throw Error('ISOLATED_BILLING_CLUSTER_STOP_UNVERIFIED');
        console.log('ISOLATED_BILLING_DISPOSABLE_CLUSTER_STOPPED=PASS');
      }
      if (success) rmSync(work, { recursive: true, force: true });
      else console.error(`ISOLATED_BILLING_DIAGNOSTICS_RETAINED=${work}`);
    },
  };
}
