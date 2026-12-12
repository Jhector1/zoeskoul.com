#!/usr/bin/env node
/**
 * ZoeBuild-only dev entrypoint: preserve original npm dev command under
 * dev:server, enforce local readiness + guarded VM check, and monitor drift.
 * Only stops child processes it created. May preserve a generated dev cache
 * once on a native route HTML 404. Preparation restores only pinned private
 * ingress services and the exact accepted Runner when stopped.
 */
import { spawn } from 'node:child_process';
import { connect } from 'node:net';
import { get } from 'node:http';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { readFileSync, lstatSync, mkdtempSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { parseEnv } from 'node:util';
import { recoverMissingTunnels, verifyStartupHealth, isRetryableStartupObservation } from './zoebuild-dev-recovery.mjs';

import { nativeDevOrigins, verifyNativePreviewRoutes, preserveNativeRouteCache, pruneNativeRouteCaches, isRouteCacheRecoveryCandidate, waitForOwnedServerExit } from './zoebuild-dev-route-readiness.mjs';

const scriptsDir = dirname(fileURLToPath(import.meta.url));
const healthScript = join(scriptsDir, 'zoebuild-startup-health.sh');
const mode = process.argv[2];
// Only the origin settings are needed by the launcher before Next loads dotenv.
// Keep the shell authoritative; never import credentials into launcher logs.
const originKeys=['ZOEBUILD_EDITOR_ORIGIN','ZOEBUILD_APPLICATION_PREVIEW_ORIGIN','ZOEBUILD_INTERNAL_AUTHORITY_HOST','APP_ORIGIN','ZOEBUILD_DEVELOPMENT_HMR_PUBLIC_ORIGIN','NEXT_PUBLIC_ZOEBUILD_DEVELOPMENT_HMR_PUBLIC_ORIGIN'];
for(const name of ['.env.development.local','.env.local','.env.development','.env']){
  const path=join(scriptsDir,'..',name);
  try{
    if(!lstatSync(path).isFile())continue;
    const parsed=parseEnv(readFileSync(path,'utf8'));
    for(const key of originKeys)if(process.env[key]===undefined&&parsed[key]!==undefined)process.env[key]=parsed[key];
  }catch(error){if(error.code!=='ENOENT')throw error;}
}

const npmCommand = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const port = numberInRange(process.env.ZOEBUILD_DEV_PORT, 3004, 1, 65535);
const startupTimeoutMs = numberInRange(process.env.ZOEBUILD_DEV_START_TIMEOUT_MS, 120000, 10000, 300000);
const watchIntervalMs = numberInRange(process.env.ZOEBUILD_DEV_WATCH_INTERVAL_MS, 120000, 30000, 600000);

function numberInRange(source, fallback, min, max) {
  if (source === undefined || source === '') return fallback;
  const value = Number(source);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    process.stderr.write(`ZOEBUILD_DEV_INVALID_INTEGER_RANGE=${min}..${max}\n`);
    process.exit(2);
  }
  return value;
}

function message(line) { process.stdout.write(`${line}\n`); }
function fail(line) { process.stderr.write(`${line}\n`); }
const verifiedHealth = result => result.code===0 && result.stdout.split(/\r?\n/).includes('STARTUP_INFRA_STATUS=PASS BROWSER_HMR_NOT_ASSERTED');

async function isListening(portToTest) {
  return await new Promise(resolve => {
    const socket = connect({ host: '127.0.0.1', port: portToTest });
    let finished = false;
    const done = value => {
      if (finished) return;
      finished = true;
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(900);
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
    socket.once('timeout', () => done(false));
  });
}

async function isHttpReady(portToTest,{activity,mayContinue,deadline}) {
  return await new Promise(resolve => {
    let finished = false;
    let timer;
    const started=Date.now();
    const done = ok => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve(ok);
    };
    const {editorHost}=nativeDevOrigins();
    const req = get(`http://127.0.0.1:${portToTest}/`, {headers:{Host:editorHost,"X-Forwarded-Host":editorHost,"X-Forwarded-Proto":"https"}}, res => {
      res.resume();
      done(res.statusCode === 200);
    });
    req.once('error', () => done(false));
    const check=()=>{
      const now=Date.now();
      if (!mayContinue() || now>=deadline || now-Math.max(started,activity())>=startupTimeoutMs) {
        done(false);
        req.destroy();
      }else timer=setTimeout(check,Math.min(500,deadline-now));
    };
    check();
  });
}

function subprocess(command, args, { capture = false, detached = false, onOutput, env = process.env } = {}) {
  const child = spawn(command, args, {
    cwd: join(scriptsDir, '..'),
    detached,
    stdio: capture || onOutput ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    env,
  });
  const completed = new Promise(resolve => {
    let stdout = '';
    let stderr = '';
    if (capture) {
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      // Health checker has already redacted secret values in its output.
      child.stdout.on('data', s => { stdout = (stdout + s).slice(-20000); });
      child.stderr.on('data', s => { stderr = (stderr + s).slice(-2000); });
    }
    if (onOutput) {
      for (const [input, output] of [[child.stdout,process.stdout],[child.stderr,process.stderr]]) {
        input.setEncoding('utf8');
        input.on('data', chunk=>{output.write(chunk);onOutput(chunk);});
      }
    }
    let settled = false;
    child.once('error', error => {
      if (settled) return;
      settled = true;
      resolve({ code: 1, signal: null, stdout, stderr, error: error.code || 'SPAWN_ERROR' });
    });
    child.once('close', (code, signal) => {
      if (settled) return;
      settled = true;
      resolve({ code: code ?? 1, signal, stdout, stderr });
    });
  });
  return { child, completed };
}

if (mode === '--provision-relay') {
  // Explicit one-time Mac service installation; normal dev never calls sudo.
  if (process.argv.length !== 3 || process.platform !== 'darwin' || process.env.NODE_ENV === 'production') {
    fail('ZOEBUILD_DEV_RELAY_PROVISION=REFUSED');
    process.exitCode = 1;
  } else {
    const result = await subprocess('/usr/bin/python3', ['-B', join(scriptsDir, 'zoebuild-native-loopback-relay.py'), '--provision']).completed;
    process.exitCode = result.code;
  }
} else if (mode === '--route-check') {
  const ready = await verifyNativePreviewRoutes({port, report: message});
  process.exitCode = ready ? 0 : 1;
} else if (mode === '--check' || mode === '--prepare' || mode === '--watch') {
  const result = await subprocess('bash', [healthScript, mode]).completed;
  process.exitCode = result.code;
} else if (mode && mode.startsWith('--') && ['--help', '-h'].includes(mode)) {
  message('Usage: npm run dev | npm run dev:check | npm run dev:prepare | npm run dev:watch');
  message('dev starts the server, checks infrastructure and warms native preview routes; dev:server bypasses health explicitly.');
  message('node scripts/zoebuild-dev-verified.mjs --route-check checks an existing local server.');
  message('npm run dev -- --provision-relay performs one-time explicit Mac socket-service installation.');
} else {
  // At most one restart, and only after a specific native-route 404.
  const retry = await runOwnedServerAttempt(true);
  if (retry) {
    message('ZOEBUILD_DEV_ROUTE_CACHE_RECOVERY=RESTARTING_ONCE');
    process.exitCode = 0;
    await runOwnedServerAttempt(false);
  }
}

async function runOwnedServerAttempt(allowCacheRecovery) {
  try{nativeDevOrigins();}catch{fail("ZOEBUILD_DEV_FAILED=CONFIGURE_NATIVE_HTTPS_ORIGINS");process.exitCode=1;return false;}
  // All other arguments pass through unchanged to the original dev script.
  if (await isListening(port)) {
    fail(`ZOEBUILD_DEV_SAFE_STOP=PORT_${port}_ALREADY_LISTENING`);
    fail('NEXT_ACTION=USE_EXISTING_SERVER_OR_STOP_IT_FROM_ITS_ORIGINAL_TERMINAL');
    process.exitCode = 1;
  } else {
    const expired=await pruneNativeRouteCaches({appDir:join(scriptsDir,'..')});
    if(expired)message(`ZOEBUILD_DEV_EXPIRED_RECOVERY_CACHES=${expired}`);
    message(`ZOEBUILD_DEV_LAUNCH=STARTING_EXISTING_NPM_DEV_SERVER PORT=${port}`);
    const args = ['run', 'dev:server'];
    if (process.argv.length > 2) args.push('--', ...process.argv.slice(2));
    // Private, per-child readiness state; never reuse a stale marker from another launch.
    const gateDir=mkdtempSync(join(tmpdir(),'zoebuild-dev-admission-'));
    const gatePath=join(gateDir,'state');
    function setAdmission(ready) {
      const staging=join(gateDir,'next');
      writeFileSync(staging,ready?'ready\n':'closed\n',{mode:0o600});
      renameSync(staging,gatePath);
    }
    setAdmission(false);
    let lastCompilationActivity=0;
    const { child, completed } = subprocess(npmCommand, args, {
      env: {...process.env, ZOEBUILD_DEV_ADMISSION_FILE:gatePath, ZOEBUILD_DEV_ADMISSION_PID:String(process.pid)},
      detached: process.platform !== 'win32',
      onOutput: chunk=>{
        if(/\bCompiling\s+\/|\bCompiled\s+\/|\bcompile:\s*\d|\bCompiled in\s+\d/.test(chunk))
          lastCompilationActivity=Date.now();
      },
    });
    let stopped = false;
    let exited = false;
    let exitResult;
    const serverDone = completed.then(result => {
      exited = true;
      exitResult = result;
      return result;
    });
    function signalChild(signal) {
      if (!child.pid || exited) return;
      try {
        // Target only the dedicated process group started by this wrapper.
        if (process.platform !== 'win32') process.kill(-child.pid, signal);
        else child.kill(signal);
      } catch (error) {
        if (error.code !== 'ESRCH') fail(`ZOEBUILD_DEV_SIGNAL_ERROR=${error.code || 'UNKNOWN'}`);
      }
    }
    async function stopOwnedServer() {
      if (stopped) return await serverDone;
      stopped = true;
      signalChild('SIGTERM');
      const result = await Promise.race([
        serverDone,
        new Promise(resolve => setTimeout(() => resolve(null), 7000).unref()),
      ]);
      if (!result) signalChild('SIGKILL');
      return await serverDone;
    }
    let stoppingFromSignal = false;
    const shutdown = signal => {
      stoppingFromSignal = true;
      try{setAdmission(false);}catch{/* shutting down the owned child regardless */}
      message(`ZOEBUILD_DEV_SHUTDOWN_SIGNAL=${signal}`);
      void stopOwnedServer();
    };
    const onInterrupt = () => shutdown('SIGINT');
    const onTerminate = () => shutdown('SIGTERM');
    process.once('SIGINT', onInterrupt);
    process.once('SIGTERM', onTerminate);
    let tick = null;
    try {
      const started=Date.now(), deadline=started+900000;
      let httpReady=false;
      while (!stoppingFromSignal && !exited && Date.now()<deadline &&
        Date.now()-Math.max(started,lastCompilationActivity)<startupTimeoutMs) {
        if (await isListening(port)) {
          httpReady=await isHttpReady(port,{activity:()=>lastCompilationActivity,
            mayContinue:()=>!stoppingFromSignal&&!exited,deadline});
          if(httpReady)break;
        }
        await new Promise(resolve => setTimeout(resolve, 350));
      }
      if (stoppingFromSignal) {
        await stopOwnedServer();
        process.exitCode = 130;
      } else if (exited) {
        fail(`ZOEBUILD_DEV_FAILED=ORIGINAL_SERVER_EXITED CODE=${exitResult.code}`);
        process.exitCode = exitResult.code || 1;
      } else if (!httpReady) {
        fail('ZOEBUILD_DEV_FAILED=NEXTJS_HTTP_200_READINESS_TIMEOUT');
        await stopOwnedServer();
        process.exitCode = 1;
      } else {
        message(`ZOEBUILD_DEV_SERVER_HTTP_READY=200 PORT=${port}`);
        message('ZOEBUILD_DEV_INFRA=VERIFYING_AND_RESTORING_MISSING_TUNNEL_IF_NEEDED');
        const runStartupCheck = async mode => {
          const result = await subprocess('bash', [healthScript, mode], { capture: true }).completed;
          if (result.stdout.trim()) message(result.stdout.trimEnd());
          return result;
        };
        let health = await verifyStartupHealth({
          prepare: () => runStartupCheck('--prepare'),
          check: () => runStartupCheck('--check'),
          mayRecover: () => !stoppingFromSignal && !exited,
          report: message,
        });
        // Keep the editor available (but no new build mutations or supervisor
        // dispatches) while a known incomplete observation persists. Recheck
        // read-only, paced, and never reinterpret uncertainty as missing infra.
        // A positively identified contract violation still fails closed.
        while(!stoppingFromSignal&&!exited&&isRetryableStartupObservation(health)) {
          message('ZOEBUILD_DEV_INFRA=WAITING_TRANSIENT_INSPECTION_ADMISSION_CLOSED');
          let timer;
          try{await Promise.race([serverDone,new Promise(resolve=>{timer=setTimeout(resolve,15000);})]);}
          finally{clearTimeout(timer);}
          if(stoppingFromSignal||exited)break;
          health=await runStartupCheck('--check');
        }
        if (stoppingFromSignal) {
          await stopOwnedServer();
          process.exitCode = 130;
        } else if (exited || !verifiedHealth(health)) {
          fail('ZOEBUILD_DEV_INFRA=FAILED_SERVER_STOPPING_NO_SILENT_FALLBACK');
          fail('NEXT_ACTION=READ_STARTUP_REPORT_OR_RUN_NPM_RUN_DEV_CHECK');
          await stopOwnedServer();
          process.exitCode = 1;
        } else {
          message('ZOEBUILD_DEV_INFRA=READY');
          message('ZOEBUILD_DEV_APPLICATION=CHECKING_NATIVE_ROUTES');
          let routeFailure = null;
          let routesReady = false;
          // A missing response is not a proven authorization violation.
          // Keep the same editor and closed gate; reverify infrastructure
          // before retrying the complete negative route suite.
          while (!stoppingFromSignal && !exited) {
            routeFailure = null;
            routesReady = await verifyNativePreviewRoutes({
              port, report: message, mayContinue: () => !stoppingFromSignal && !exited,
              activity:()=>lastCompilationActivity, routeTimeoutMs:startupTimeoutMs,
              onFailure: failure => { routeFailure = failure; },
            });
            if (routesReady || stoppingFromSignal || exited ||
                routeFailure?.reason !== 'timeout' || routeFailure.status !== null) break;
            message('ZOEBUILD_DEV_APPLICATION=WAITING_TRANSIENT_ROUTE_ADMISSION_CLOSED');
            message('ZOEBUILD_DEV_ADMISSION=CLOSED');
            do {
              let timer;
              try { await Promise.race([serverDone,new Promise(resolve=>{timer=setTimeout(resolve,15000);})]); }
              finally { clearTimeout(timer); }
              if (stoppingFromSignal || exited) break;
              health = await runStartupCheck('--check');
            } while (isRetryableStartupObservation(health) && !stoppingFromSignal && !exited);
            if (stoppingFromSignal || exited) break;
            if (!verifiedHealth(health)) {
              fail('ZOEBUILD_DEV_INFRA=FAILED_SERVER_STOPPING_NO_SILENT_FALLBACK');
              break;
            }
            message('ZOEBUILD_DEV_APPLICATION=RECHECKING_NATIVE_ROUTES');
          }
          if (stoppingFromSignal || !routesReady || exited) {
            const recoverable = allowCacheRecovery && !stoppingFromSignal && !exited &&
              isRouteCacheRecoveryCandidate(routeFailure);
            if (!stoppingFromSignal) fail('ZOEBUILD_DEV_APPLICATION=FAILED_SERVER_STOPPING');
            await stopOwnedServer();
            process.exitCode = stoppingFromSignal ? 130 : 1;
            if (recoverable && !stoppingFromSignal) {
              const quiescent = await waitForOwnedServerExit({
                pid: child.pid, port, mayContinue: () => !stoppingFromSignal,
              });
              if (!quiescent) {
                fail('ZOEBUILD_DEV_ROUTE_CACHE_RECOVERY=REFUSED_SERVER_NOT_QUIESCENT');
              } else {
                const recovery = await preserveNativeRouteCache({
                  appDir: join(scriptsDir, '..'),
                  mayContinue: () => !stoppingFromSignal,
                });
                message('ZOEBUILD_DEV_ROUTE_CACHE_RECOVERY=' + recovery.status);
                if (recovery.backup) message('ZOEBUILD_DEV_ROUTE_CACHE_BACKUP=' + recovery.backup);
                if (recovery.status === 'BACKUP_PRESERVED' && !stoppingFromSignal) return true;
              }
              if (stoppingFromSignal) process.exitCode = 130;
            }
          } else {
            setAdmission(true);
            message('ZOEBUILD_DEV_APPLICATION=READY');
            message('ZOEBUILD_DEV_ADMISSION=OPEN');
            message('ZOEBUILD_BROWSER_NATIVE_HMR=NOT_ASSERTED_OPEN_AUTHENTICATED_PROJECT_PREVIEW');
            message(`ZOEBUILD_DEV_MONITOR=ENABLED_INTERVAL_${Math.floor(watchIntervalMs / 1000)}s`);
            message('ZOEBUILD_DEV_STOP=CTRL_C');
            let active = false;
            let lastState = 'PASS';
            let lastDbState = null;
            tick = setInterval(async () => {
              if (stoppingFromSignal || exited || active) return;
              active = true;
              try {
                const check = await recoverMissingTunnels({
                  check: async () => {
                    const result=await subprocess('bash', [healthScript, '--check'], { capture: true }).completed;
                    if(!stoppingFromSignal&&!exited&&!verifiedHealth(result))setAdmission(false);
                    return result;
                  },
                  prepare: () => subprocess('bash', [healthScript, '--prepare'], { capture: true }).completed,
                  mayRecover: () => !stoppingFromSignal && !exited,
                  report: message,
                });
                const state = verifiedHealth(check) ? 'PASS' : 'FAIL';
                if(!stoppingFromSignal&&!exited)setAdmission(state==='PASS');
                const dbState = check.stdout.split('\n').find(line => line.startsWith('DB_TRANSPORT_STATE=')) ?? null;
                if (state !== lastState || state === 'FAIL' || dbState !== lastDbState) {
                  message(`ZOEBUILD_DEV_MONITOR_STATUS=${state}`);
                  message(`ZOEBUILD_DEV_ADMISSION=${state==='PASS'?'OPEN':'CLOSED'}`);
                  for (const line of check.stdout.split('\n')) {
                    if (/^(REDACTED_REPORT_LOG|STARTUP_INFRA_STATUS|NEXT_ACTION|MAC_3004_HTTP|MAC_3004_PROBE_EXIT|SSH_DEV_VM|SSH_DEV_VM_PROBE_EXIT|VM_33004_HTTP|VM_AUTHORITY_LISTENER_COUNT|RUNNER_TUNNEL_8080|RUNNER_TUNNEL_HTTP|TUNNEL_RECOVERY|RUNNER_UID1001|RUNNER_AUTHORITY_PROBE|RUNNER_AUTHORITY_HTTP|VM_INSPECTION|AUTHORITY_SECRET_COMPARE|DB_TRANSPORT_STATE|DB_TRANSPORT_DIAGNOSTIC|NATIVE_HTTPS_TUNNEL|NATIVE_HTTPS_INGRESS_STATE|NATIVE_HTTPS_RELAY_STATE|NATIVE_HTTPS_FORWARD_STATE|NATIVE_INGRESS_LIFECYCLE|RUNNER_LIFECYCLE)=/.test(line)) message(line);
                  }
                }
                lastState = state;
                lastDbState = dbState;
              } catch {
                if(!stoppingFromSignal&&!exited){
                  try{setAdmission(false);}catch{
                    // A failed admission write must not leave a stale ready marker.
                    try{rmSync(gatePath,{force:true});}catch{void stopOwnedServer();}
                  }
                }
                fail('ZOEBUILD_DEV_MONITOR_STATUS=FAIL_INSPECTION_ERROR');
              } finally {
                active = false;
              }
            }, watchIntervalMs);
            const result = await serverDone;
            if (!stoppingFromSignal) {
              fail(`ZOEBUILD_DEV_SERVER_EXITED=YES CODE=${result.code} SIGNAL=${result.signal || 'NONE'}`);
              process.exitCode = result.code === 0 ? 0 : result.code || 1;
            } else {
              process.exitCode = 130;
            }
          }
        }
      }
    } catch (error) {
      fail(`ZOEBUILD_DEV_UNEXPECTED_ERROR=${error.code || error.name || 'UNKNOWN'}`);
      await stopOwnedServer();
      process.exitCode = 1;
    } finally {
      if (tick) clearInterval(tick);
      rmSync(gateDir,{recursive:true,force:true});
      process.removeListener('SIGINT', onInterrupt);
      process.removeListener('SIGTERM', onTerminate);
    }
  }
}
