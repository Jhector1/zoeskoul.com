#!/usr/bin/env node
/**
 * Ensure the existing ZoeBuild Mac -> Ubuntu VM Runner SSH forwarding exists.
 * No Docker changes, no secrets printed, no process termination.
 * Shared by launcher preparation and read-only monitoring.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nativeDevOrigins } from './zoebuild-dev-route-readiness.mjs';

const PORT = 8080;
const NATIVE_HTTPS_RELAY_PORT = 24443;
const SSH_ALIAS = 'zoeskoul-dev';
const FORWARD = '127.0.0.1:8080:127.0.0.1:80';
const mode = process.argv[2] ?? '--prepare';
const nativeHttps = process.argv[3] === '--native-https';
if (!['--check', '--prepare'].includes(mode) || process.env.NODE_ENV === 'production' ||
    (process.argv[3] !== undefined && !nativeHttps) || process.argv.length > 4) {
  console.error('RUNNER_TUNNEL_CHECK=REFUSED_MODE_OR_ENVIRONMENT');
  process.exit(1);
}
const sshOptions = ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
  '-o', 'ControlMaster=no', '-o', 'ControlPath=none', '-o', 'ConnectTimeout=6',
  '-o', 'ServerAliveInterval=20', '-o', 'ServerAliveCountMax=3'];

function run(command, args, timeout = 12000) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    timeout,
    env: { ...process.env, LC_ALL: 'C' },
  });
  if (result.error) throw new Error(`${command}: ${result.error.code ?? result.error.message}`);
  return result;
}

// Match the app-specific env-file order used for local development.
for (const name of ['.env.development.local', '.env.local', '.env.development', '.env']) {
  const file = resolve(process.cwd(), name);
  if (existsSync(file)) process.loadEnvFile(file);
}

if (process.env.NODE_ENV === 'production') process.exit(1);
const base = process.env.RUNNER_BASE_URL;
if (!nativeHttps && !base) {
  console.error('RUNNER_TUNNEL_CHECK=FAILED_RUNNER_BASE_URL_MISSING');
  process.exit(1);
}
let runner;
try {
  if (!nativeHttps) runner = new URL(base);
} catch {
  console.error('RUNNER_TUNNEL_CHECK=FAILED_RUNNER_BASE_URL_INVALID');
  process.exit(1);
}
if (runner && (runner.protocol !== 'http:' || runner.hostname !== 'runner.localhost' || runner.port !== String(PORT))) {
  console.log('RUNNER_TUNNEL_CHECK=SKIPPED_NON_DEFAULT_RUNNER');
  process.exit(0);
}

function listeners(port = PORT) {
  const result = run('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fpc'], 6000);
  if ((result.status !== 0 && result.status !== 1) || result.stderr.trim()) {
    throw new Error(`lsof failed (exit ${result.status ?? 'unknown'})`);
  }
  const entries = [];
  let current;
  for (const line of result.stdout.split(/\r?\n/)) {
    if (line.startsWith('p')) {
      current = { pid: line.slice(1), command: '' };
      entries.push(current);
    } else if (line.startsWith('c') && current) {
      current.command = line.slice(1).trim();
    }
  }
  return entries;
}

function probe() {
  const result = run('curl', [
    '--noproxy', '*', '--ipv4', '--silent', '--show-error',
    '--connect-timeout', '2', '--max-time', '4',
    '--resolve', `runner.localhost:${PORT}:127.0.0.1`,
    '--output', '/dev/null', '--write-out', '%{http_code}',
    `http://runner.localhost:${PORT}/healthz`,
  ], 6500);
  const status = result.stdout.trim();
  console.log(`RUNNER_TUNNEL_HTTP=${/^\d{3}$/.test(status) ? status : '000'}`);
  return result.status === 0 && status === '200';
}

function checkedListener() {
  const entries = listeners();
  if (entries.length === 0) return false;
  // Never treat another application's port 8080 as ZoeBuild's SSH tunnel.
  if (entries.some(({ command }) => command !== 'ssh')) {
    console.error('RUNNER_TUNNEL_CHECK=PORT_8080_OWNED_BY_NON_SSH_PROCESS');
    process.exit(1);
  }
  return true;
}

function verifyVm() {
  const identity = run('ssh', ['-T', ...sshOptions, '-o', 'ClearAllForwardings=yes', SSH_ALIAS,
    'printf "%s|%s" "$(hostname)" "$(id -un)"'], 12000);
  return identity.status === 0 && identity.stdout.trim() === 'jean-VirtualBox|jean';
}

function nativeHttpsProbe({ editorHost, previewHost }) {
  const ca = join(homedir(), '.zoeskoul', 'origin-m4', 'ubuntu-root.crt');
  let caFile;
  try { caFile = lstatSync(ca); } catch { throw new Error('NATIVE_CA_UNVERIFIED'); }
  if (!caFile.isFile() || caFile.uid !== process.getuid() || (caFile.mode & 0o022)) {
    throw new Error('NATIVE_CA_UNVERIFIED');
  }
  for (const [role, host, expected] of [['EDITOR', editorHost, '200'], ['PREVIEW', previewHost, '401']]) {
    let accepted = false;
    const timeouts = [7, 15];
    for (const [index, seconds] of timeouts.entries()) {
      let response;
      try {
        response = run('curl', ['--noproxy', '*', '--silent', '--show-error',
          '--connect-timeout', '2', '--max-time', String(seconds), '--cacert', ca,
          '--resolve', `${host}:443:127.0.0.1`, '--output', '/dev/null', '--write-out', '%{http_code}',
          `https://${host}/`], (seconds + 2) * 1000);
      } catch (error) {
        if (error.message !== 'curl: ETIMEDOUT') throw error;
        response = {status: 28, stdout: ''};
      }
      const rawStatus = response.stdout.trim();
      const status = /^\d{3}$/.test(rawStatus) ? rawStatus : '000';
      const exit = Number.isInteger(response.status) ? String(response.status) : 'UNKNOWN';
      console.log(`NATIVE_HTTPS_PROBE=${role} STATUS=${status} CURL_EXIT=${exit} ATTEMPT=${index + 1}`);
      if (response.status === 0 && rawStatus === expected) { accepted = true; break; }
      // Retry only transient HTTP gateway failures or timeouts during verification or preparation.
      // Certificate failures, unexpected authorization and redirects are never accepted.
      if (!(response.status === 28 || (response.status === 0 && ['502', '503', '504'].includes(rawStatus)))) break;
    }
    if (!accepted) return false;
  }
  return true;
}


// A failed SSH inspection is not evidence that the ingress is missing.
// Check the exact VM and classify its loopback-only listener even when the
// Mac relay or forward is absent. Never terminate an existing listener.
function inspectNativeIngress() {
  if (!verifyVm()) return 'VM_IDENTITY_UNVERIFIED';
  const result = run('ssh', ['-T', ...sshOptions, '-o', 'ClearAllForwardings=yes', SSH_ALIAS,
    `set -e; test "$(hostname)|$(id -un)" = 'jean-VirtualBox|jean'; rows=$(ss -H -ltn '( sport = :18443 )'); printf '%s\\n' "$rows" | awk 'NF { n++; if ($4 == "127.0.0.1:18443") localPort++ } END { if (n == 0) print "VM_INGRESS_MISSING"; else if (n == 1 && localPort == 1) print "VM_INGRESS_READY"; else print "VM_INGRESS_CONFLICT" }'`], 12000);
  const state = result.stdout.trim();
  return result.status === 0 && ['VM_INGRESS_MISSING', 'VM_INGRESS_READY', 'VM_INGRESS_CONFLICT'].includes(state)
    ? state : 'VM_INGRESS_INSPECTION_UNAVAILABLE';
}

function provisionedRelayListener() {
  const relay = run('python3', ['-B', fileURLToPath(new URL('./zoebuild-native-loopback-relay.py', import.meta.url)), '--check-listener'], 7000);
  return relay.status === 0 && relay.stdout.trim() === 'MAC_TLS_RELAY_LISTENER=PROVISIONED_UNVERIFIED';
}

function ensureNativeHttps() {
  const origins = nativeDevOrigins();
  if (process.env.ZOEBUILD_APPLICATION_PREVIEW_ORIGIN !== 'https://localhost') {
    console.log('NATIVE_HTTPS_TUNNEL=EXTERNAL_ORIGINS');
    return true;
  }
  // Probe both HTTPS hosts with the enrolled CA; never use insecure TLS.
  try {
    if (nativeHttpsProbe(origins)) {
      if (!provisionedRelayListener()) {
        console.log('NATIVE_HTTPS_RELAY_STATE=SERVICE_UNVERIFIED');
        console.log('NATIVE_HTTPS_TUNNEL=RELAY_UNAVAILABLE');
        return false;
      }
      console.log('NATIVE_HTTPS_TUNNEL=HEALTHY');
      return true;
    }
  } catch (error) {
    if (error.message !== 'NATIVE_CA_UNVERIFIED') throw error;
    console.log('NATIVE_HTTPS_TUNNEL=CA_UNVERIFIED');
    return false;
  }
  const ingress = inspectNativeIngress();
  console.log(`NATIVE_HTTPS_INGRESS_STATE=${ingress}`);
  const relayReady = provisionedRelayListener();
  const forward = listeners(NATIVE_HTTPS_RELAY_PORT);
  console.log(`NATIVE_HTTPS_RELAY_STATE=${relayReady ? 'PRESENT_UNVERIFIED' : 'SERVICE_UNVERIFIED'}`);
  console.log(`NATIVE_HTTPS_FORWARD_STATE=${forward.length === 0 ? 'MISSING' : forward.every(x => x.command === 'ssh') ? 'PRESENT_UNVERIFIED' : 'CONFLICT'}`);
  if (ingress !== 'VM_INGRESS_READY') {
    console.log(`NATIVE_HTTPS_TUNNEL=${ingress}`);
    return false;
  }
  if (!relayReady) {
    console.log('NATIVE_HTTPS_TUNNEL=RELAY_UNAVAILABLE');
    return false;
  }
  if (forward.length !== 0) {
    console.log(forward.every(x => x.command === 'ssh') ? 'NATIVE_HTTPS_TUNNEL=EXISTING_FORWARD_PROBE_FAILED' : 'NATIVE_HTTPS_TUNNEL=FORWARD_CONFLICT');
    return false;
  }
  console.log('NATIVE_HTTPS_TUNNEL=MISSING');
  if (mode === '--check') return false;
  const result = run('ssh', ['-fNT', ...sshOptions, '-o', 'ExitOnForwardFailure=yes', '-o', 'GatewayPorts=no',
    '-L', `127.0.0.1:${NATIVE_HTTPS_RELAY_PORT}:127.0.0.1:18443`, SSH_ALIAS], 15000);
  const ready = result.status === 0 && nativeHttpsProbe(origins);
  console.log(`NATIVE_HTTPS_TUNNEL=${ready ? 'RESTORED' : 'NOT_VERIFIED'}`);
  return ready;
}

try {
  if (nativeHttps) process.exit(ensureNativeHttps() ? 0 : 1);
  if (checkedListener()) {
    if (!probe()) throw new Error('Existing SSH port forward is not serving Runner HTTP');
    console.log('RUNNER_TUNNEL_8080=REUSED_HEALTHY_EXISTING');
    process.exit(0);
  }

  console.log('RUNNER_TUNNEL_8080=MISSING');
  if (mode === '--check') process.exit(1);
  if (!verifyVm()) {
    throw new Error('Refused unexpected or unavailable development VM identity');
  }
  const result = run('ssh', [
    '-f', '-N', '-T', ...sshOptions,
    '-o', 'ExitOnForwardFailure=yes', '-o', 'GatewayPorts=no',
    '-L', FORWARD, SSH_ALIAS,
  ], 15000);
  if (result.status !== 0) throw new Error('SSH forwarding failed; existing listeners unchanged');

  if (!checkedListener()) throw new Error('SSH forwarding command exited without a port-8080 listener');
  if (!probe()) throw new Error('Port 8080 is listening, but Runner HTTP is not ready');
  console.log('RUNNER_TUNNEL_8080=RESTORED_AND_HTTP_RESPONDING');
} catch (error) {
  console.error('RUNNER_TUNNEL_CHECK=FAIL', error.message);
  process.exitCode = 1;
}
