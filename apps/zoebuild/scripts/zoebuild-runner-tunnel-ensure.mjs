#!/usr/bin/env node
/**
 * Ensure the existing ZoeBuild Mac -> Ubuntu VM Runner SSH forwarding exists.
 * No Docker changes, no secrets printed, no process termination.
 * Shared by launcher preparation and read-only monitoring.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const PORT = 8080;
const SSH_ALIAS = 'zoeskoul-dev';
const FORWARD = '127.0.0.1:8080:127.0.0.1:80';
const mode = process.argv[2] ?? '--prepare';
if (!['--check', '--prepare'].includes(mode) || process.env.NODE_ENV === 'production') {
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
if (!base) {
  console.error('RUNNER_TUNNEL_CHECK=FAILED_RUNNER_BASE_URL_MISSING');
  process.exit(1);
}
let runner;
try {
  runner = new URL(base);
} catch {
  console.error('RUNNER_TUNNEL_CHECK=FAILED_RUNNER_BASE_URL_INVALID');
  process.exit(1);
}
if (runner.protocol !== 'http:' || runner.hostname !== 'runner.localhost' || runner.port !== String(PORT)) {
  console.log('RUNNER_TUNNEL_CHECK=SKIPPED_NON_DEFAULT_RUNNER');
  process.exit(0);
}

function listeners() {
  const result = run('lsof', ['-nP', `-iTCP:${PORT}`, '-sTCP:LISTEN', '-Fpc'], 6000);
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

try {
  if (checkedListener()) {
    if (!probe()) throw new Error('Existing SSH port forward is not serving Runner HTTP');
    console.log('RUNNER_TUNNEL_8080=REUSED_HEALTHY_EXISTING');
    process.exit(0);
  }

  console.log('RUNNER_TUNNEL_8080=MISSING');
  if (mode === '--check') process.exit(1);
  const identity = run('ssh', ['-T', ...sshOptions, '-o', 'ClearAllForwardings=yes', SSH_ALIAS,
    'printf "%s|%s" "$(hostname)" "$(id -un)"'], 12000);
  if (identity.status !== 0 || identity.stdout.trim() !== 'jean-VirtualBox|jean') {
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
