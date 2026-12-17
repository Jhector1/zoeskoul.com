// Incomplete probes are not proof of missing listeners or mismatched secrets.
function unavailable(lines) {
  return ['SSH_DEV_VM=FAIL_INSPECTION_UNAVAILABLE', 'MAC_3004_PROBE_EXIT=28',
    'VM_INSPECTION=FAILED', 'RUNNER_AUTHORITY_PROBE=FAILED',
    'RUNNER_AUTHORITY_HTTP=000_TIMEOUT',
    'NATIVE_HTTPS_TUNNEL=VM_INGRESS_INSPECTION_UNAVAILABLE',
    'RUNNER_LIFECYCLE=COMMAND_FAILED_DOCKER', 'NATIVE_INGRESS_LIFECYCLE=COMMAND_FAILED_DOCKER',
    'RUNNER_LIFECYCLE=INSPECTION_UNAVAILABLE', 'RUNNER_LIFECYCLE=VM_INGRESS_INSPECTION_UNAVAILABLE',
    'NATIVE_INGRESS_LIFECYCLE=INSPECTION_UNAVAILABLE', 'NATIVE_INGRESS_LIFECYCLE=VM_INGRESS_INSPECTION_UNAVAILABLE'].some(line => lines.has(line)) || (lines.has('NATIVE_HTTPS_TUNNEL=EXISTING_FORWARD_PROBE_FAILED') &&
    [...lines].some(line => /^NATIVE_HTTPS_PROBE=(EDITOR|PREVIEW) STATUS=(000 CURL_EXIT=28|50[234] CURL_EXIT=0) ATTEMPT=[12]$/.test(line)));
}
function hardFailure(lines) {
  if ([...lines].some(line=>(line.startsWith('NATIVE_INGRESS_LIFECYCLE=') || line.startsWith('RUNNER_LIFECYCLE=')) &&
    !['READY','MISSING','INSPECTION_UNAVAILABLE','VM_INGRESS_INSPECTION_UNAVAILABLE','COMMAND_FAILED_DOCKER'].includes(line.split('=')[1]))) return true;
  return ['SSH_DEV_VM=FAIL_UNEXPECTED_IDENTITY', 'AUTHORITY_SECRET_COMPARE=FAIL_MISMATCH',
    'RUNNER_AUTHORITY_ENDPOINT=FAIL_INVALID', 'RUNNER_AUTHORITY_ENDPOINT=FAIL_UNEXPECTED',
    'MAC_BASE_ENV_CONTRACT=FAIL', 'MAC_DEV_OVERLAY=ABSENT_OR_UNSAFE',
    'MAC_AUTHORITY_SECRET=MISSING', 'RUNNER_AUTHORITY_SECRET=MISSING',
    'RUNNER_TUNNEL_CHECK=PORT_8080_OWNED_BY_NON_SSH_PROCESS',
    'NATIVE_HTTPS_TUNNEL=VM_IDENTITY_UNVERIFIED',
    'NATIVE_HTTPS_TUNNEL=CA_UNVERIFIED',
    'NATIVE_HTTPS_TUNNEL=VM_INGRESS_CONFLICT',
    'NATIVE_HTTPS_FORWARD_STATE=CONFLICT', 'NATIVE_HTTPS_TUNNEL=FORWARD_CONFLICT'].some(line => lines.has(line));
}
const evidence = result => new Set(result.stdout.split(/\r?\n/));
export function isRetryableStartupObservation(result) {
  const lines=evidence(result);
  return result.code!==0&&unavailable(lines)&&!hardFailure(lines);
}

/** Startup prepares once; an incomplete observation gets one read-only retry. */
export async function verifyStartupHealth({ prepare, check, mayRecover, report }) {
  let result = await prepare();
  if (isRetryableStartupObservation(result) && mayRecover()) {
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
  const missing = lines.has('DB_TRANSPORT_STATE=RECOVERABLE') || lines.has('RUNNER_TUNNEL_8080=MISSING') ||
    lines.has('VM_AUTHORITY_LISTENER_COUNT=0') || lines.has('NATIVE_HTTPS_TUNNEL=MISSING') || lines.has('NATIVE_INGRESS_LIFECYCLE=MISSING') || lines.has('RUNNER_LIFECYCLE=MISSING');
  if ((before.code === 0 && !lines.has('DB_TRANSPORT_STATE=RECOVERABLE')) || !missing || !mayRecover()) return before;
  // The canonical preparation script rechecks the local contract and VM identity.
  report('ZOEBUILD_DEV_MONITOR_RECOVERY=ATTEMPT_MISSING_TUNNEL');
  const after = await prepare();
  const ready = (!lines.has('DB_TRANSPORT_STATE=RECOVERABLE') || after.stdout.split(/\r?\n/).includes('DB_TRANSPORT_STATE=HEALTHY')) && after.code === 0 && after.stdout.split(/\r?\n/)
    .includes('STARTUP_INFRA_STATUS=PASS BROWSER_HMR_NOT_ASSERTED');
  report(`ZOEBUILD_DEV_MONITOR_RECOVERY=${ready ? 'VERIFIED' : 'NOT_VERIFIED'}`);
  return after;
}
