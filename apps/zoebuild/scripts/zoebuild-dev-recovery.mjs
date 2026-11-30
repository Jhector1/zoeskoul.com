// Incomplete probes are not proof of missing listeners or mismatched secrets.
function unavailable(lines) {
  return ['SSH_DEV_VM=FAIL_INSPECTION_UNAVAILABLE', 'MAC_3004_PROBE_EXIT=28',
    'VM_INSPECTION=FAILED', 'RUNNER_AUTHORITY_PROBE=FAILED',
    'RUNNER_AUTHORITY_HTTP=000_TIMEOUT'].some(line => lines.has(line));
}
function hardFailure(lines) {
  return ['SSH_DEV_VM=FAIL_UNEXPECTED_IDENTITY', 'AUTHORITY_SECRET_COMPARE=FAIL_MISMATCH',
    'RUNNER_AUTHORITY_ENDPOINT=FAIL_INVALID', 'RUNNER_AUTHORITY_ENDPOINT=FAIL_UNEXPECTED',
    'MAC_BASE_ENV_CONTRACT=FAIL', 'MAC_DEV_OVERLAY=ABSENT_OR_UNSAFE',
    'MAC_AUTHORITY_SECRET=MISSING', 'RUNNER_AUTHORITY_SECRET=MISSING',
    'RUNNER_TUNNEL_CHECK=PORT_8080_OWNED_BY_NON_SSH_PROCESS'].some(line => lines.has(line));
}
const evidence = result => new Set(result.stdout.split(/\r?\n/));

/** Startup prepares once; an incomplete observation gets one read-only retry. */
export async function verifyStartupHealth({ prepare, check, mayRecover, report }) {
  let result = await prepare();
  const lines = evidence(result);
  if (result.code !== 0 && unavailable(lines) && !hardFailure(lines) && mayRecover()) {
    report('ZOEBUILD_DEV_STARTUP_INSPECTION=RECHECK_TRANSIENT_FAILURE');
    result = await check();
    report(`ZOEBUILD_DEV_STARTUP_INSPECTION=${result.code === 0 ? 'RECHECK_PASSED' : 'RECHECK_NOT_VERIFIED'}`);
  }
  return result;
}

/** A single bounded recovery decision per existing launcher monitor tick. */
export async function recoverMissingTunnels({ check, prepare, mayRecover, report }) {
  let before = await check();
  let lines = new Set(before.stdout.split(/\r?\n/));
  // Incomplete transport observations are not evidence that a listener is absent.
  // Reconfirm once, read-only, on the same monitor tick. Never retry identity drift.
  const inspectionUnavailable = () => unavailable(lines);
  if (before.code !== 0 && inspectionUnavailable() &&
      !hardFailure(lines) && mayRecover()) {
    report('ZOEBUILD_DEV_MONITOR_INSPECTION=RECHECK_TRANSIENT_FAILURE');
    before = await check();
    lines = new Set(before.stdout.split(/\r?\n/));
    report(`ZOEBUILD_DEV_MONITOR_INSPECTION=${before.code === 0 && lines.has('STARTUP_INFRA_STATUS=PASS BROWSER_HMR_NOT_ASSERTED') ? 'RECHECK_PASSED' : 'RECHECK_NOT_VERIFIED'}`);
  }
  if (inspectionUnavailable() || hardFailure(lines)) return before;
  const missing = lines.has('RUNNER_TUNNEL_8080=MISSING') ||
    lines.has('VM_AUTHORITY_LISTENER_COUNT=0');
  if (before.code === 0 || !missing || !mayRecover()) return before;
  // The canonical preparation script rechecks the local contract and VM identity.
  report('ZOEBUILD_DEV_MONITOR_RECOVERY=ATTEMPT_MISSING_TUNNEL');
  const after = await prepare();
  const ready = after.code === 0 && after.stdout.split(/\r?\n/)
    .includes('STARTUP_INFRA_STATUS=PASS BROWSER_HMR_NOT_ASSERTED');
  report(`ZOEBUILD_DEV_MONITOR_RECOVERY=${ready ? 'VERIFIED' : 'NOT_VERIFIED'}`);
  return after;
}
