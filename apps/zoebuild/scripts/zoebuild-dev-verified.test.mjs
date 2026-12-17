import { copyFileSync as copyRecoveryFixture } from "node:fs";
import { dirname as recoveryDir, join as recoveryJoin } from "node:path";
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, mkdir, rm, writeFile, copyFile, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = join(dirname(fileURLToPath(import.meta.url)), 'zoebuild-dev-verified.mjs');

async function freePort() {
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function temporaryApp({ failHealth = false, failRoute = false, transientHealth = false, holdHealth = false, persistentTransient = false, holdRoute = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'zoebuild-dev-startup-test-'));
  const app = join(root, 'apps', 'zoebuild');
  const scripts = join(app, 'scripts');
  await mkdir(scripts, { recursive: true });
  await copyFile(source, join(scripts, 'zoebuild-dev-verified.mjs'));
  await copyFile(join(dirname(source),'zoebuild-dev-route-readiness.mjs'),join(scripts,'zoebuild-dev-route-readiness.mjs'));
  copyRecoveryFixture(new URL("./zoebuild-dev-recovery.mjs", import.meta.url), recoveryJoin(recoveryDir(join(scripts, 'zoebuild-dev-verified.mjs')), "zoebuild-dev-recovery.mjs"));
  await writeFile(join(app, 'package.json'), JSON.stringify({ private:true, scripts: {
    'dev:server':'node fake-server.mjs',
  } }, null, 2));
  await writeFile(join(app, 'fake-server.mjs'), `import { createServer } from 'node:http';
    const {readFileSync,existsSync}=await import('node:fs');
    const s = createServer((req,res) => {
      if(req.url==='/fixture-gate'){res.end(readFileSync(process.env.ZOEBUILD_DEV_ADMISSION_FILE,'utf8'));return;}
      if(req.headers.host!=='editor.example.com'){res.writeHead(req.headers.host==='invalid.preview-example.net'?421:req.method==='GET'?401:403,{'Cache-Control':'no-store'});res.end();return;}
      if(req.method==='POST'){
        if(req.headers.cookie||req.headers.authorization||req.headers['x-zoebuild-preview-authority'])throw Error('probe sent credentials');
        if(${failRoute}&&req.url.endsWith('/read-access')){res.writeHead(404,{'Content-Type':'text/html'});res.end('missing');return;}
        if(${holdRoute}&&req.url.endsWith('/start')&&!existsSync('release-route'))return;
        const authority=req.url==='/api/internal/build/preview-source-authority';
        res.writeHead(authority?403:401,{'Content-Type':'application/json'});
        res.end(JSON.stringify(authority?{ok:false}:{ok:false,code:'BUILD_AUTH_REQUIRED'}));return;
      }
      res.writeHead(200, {'Content-Type':'text/plain'}); res.end('ok');
    });
    s.listen(Number(process.env.ZOEBUILD_DEV_PORT), '127.0.0.1');
    process.on('SIGTERM', () => s.close(() => process.exit(0)));
    process.on('SIGINT', () => s.close(() => process.exit(0)));
  `);
  await writeFile(join(scripts, 'zoebuild-startup-health.sh'), `#!/bin/bash
    echo REDACTED_REPORT_LOG=/tmp/fixture-report
    if [ "${holdHealth?'yes':'no'}" = yes ]; then
      while [ ! -f "$PWD/release-health" ]; do sleep 0.1; done
    fi
    if [ "${persistentTransient?'yes':'no'}" = yes ] || { [ "${transientHealth?'yes':'no'}" = yes ] && [ "$1" = --prepare ]; }; then
      echo RUNNER_LIFECYCLE=COMMAND_FAILED_DOCKER
      echo 'NATIVE_HTTPS_PROBE=PREVIEW STATUS=000 CURL_EXIT=28 ATTEMPT=1'
      echo NATIVE_HTTPS_TUNNEL=EXISTING_FORWARD_PROBE_FAILED
      echo STARTUP_INFRA_STATUS=FAIL
      exit 1
    fi
    if [ "${failHealth ? 'yes' : 'no'}" = yes ]; then
      echo STARTUP_INFRA_STATUS=FAIL
      exit 1
    fi
    echo "STARTUP_INFRA_STATUS=PASS BROWSER_HMR_NOT_ASSERTED"
    exit 0
  `);
  await chmod(join(scripts, 'zoebuild-startup-health.sh'), 0o755);
  return { root, app, launcher: join(scripts, 'zoebuild-dev-verified.mjs') };
}

function execWrapper(app, port, args = []) {
  const child = spawn(process.execPath, [app.launcher, ...args], {
    cwd: app.app,
    env: { ...process.env, ZOEBUILD_EDITOR_ORIGIN:'https://editor.example.com',ZOEBUILD_APPLICATION_PREVIEW_ORIGIN:'https://preview-example.net', ZOEBUILD_DEV_PORT: String(port), ZOEBUILD_DEV_START_TIMEOUT_MS: '10000', ZOEBUILD_DEV_WATCH_INTERVAL_MS: '30000' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', x => output += x);
  child.stderr.on('data', x => output += x);
  const done = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal, output })));
  return { child, done, readOutput: () => output };
}

async function until(predicate, ms = 11000) {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if (await predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 80));
  }
  throw new Error('test wait timed out');
}

async function probe(port) {
  const { connect } = await import('node:net');
  return await new Promise(resolve => {
    const s = connect(port, '127.0.0.1');
    s.once('connect', () => { s.end(); resolve(true); });
    s.once('error', () => resolve(false));
  });
}

test('check mode reports checks without launching a server', async () => {
  const app = await temporaryApp();
  try {
    const run = execWrapper(app, await freePort(), ['--check']);
    const result = await run.done;
    assert.equal(result.code, 0);
    assert.match(result.output, /STARTUP_INFRA_STATUS=PASS/);
    assert.doesNotMatch(result.output, /ZOEBUILD_DEV_SERVER_HTTP_READY/);
  } finally { await rm(app.root, { force: true, recursive: true }); }
});

test('successful startup checks health and stops only its own server', async () => {
  const app = await temporaryApp();
  const port = await freePort();
  const run = execWrapper(app, port);
  try {
    await until(() => run.readOutput().includes('ZOEBUILD_DEV_APPLICATION=READY'));
    assert.match(run.readOutput(), /ZOEBUILD_DEV_ROUTE_READINESS=PASS/);
    assert.equal(await probe(port), true);
    assert.match(run.readOutput(), /ZOEBUILD_DEV_MONITOR=ENABLED/);
    run.child.kill('SIGTERM');
    const result = await run.done;
    assert.equal(result.code, 130);
    await until(async () => !(await probe(port)), 2000).catch(() => {});
    assert.equal(await probe(port), false);
  } finally { run.child.kill('SIGTERM'); await rm(app.root, { force: true, recursive: true }); }
});

test('failure in infrastructure health shuts down launched server and exits nonzero', async () => {
  const app = await temporaryApp({ failHealth: true });
  const port = await freePort();
  const run = execWrapper(app, port);
  try {
    const result = await run.done;
    assert.notEqual(result.code, 0);
    assert.match(result.output, /ZOEBUILD_DEV_INFRA=FAILED_SERVER_STOPPING_NO_SILENT_FALLBACK/);
    assert.equal(await probe(port), false);
  } finally { run.child.kill('SIGTERM'); await rm(app.root, { force: true, recursive: true }); }
});

test('already occupied port safely stops without touching existing listener', async () => {
  const app = await temporaryApp();
  const server = createServer(s => { s.on('error', () => {}); s.end('existing'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    const run = execWrapper(app, port);
    const result = await run.done;
    assert.notEqual(result.code, 0);
    assert.match(result.output, /PORT_\d+_ALREADY_LISTENING/);
    assert.equal(await probe(port), true);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await rm(app.root, { force: true, recursive: true });
  }
});


test('HTML 404 on critical route fails application readiness and stops only owned server', async () => {
  const app = await temporaryApp({failRoute:true});
  const port = await freePort();
  const run = execWrapper(app,port);
  try {
    const result=await run.done;
    assert.notEqual(result.code,0);
    assert.match(result.output,/"route":"read-access","ok":false,"status":404,"reason":"non_json_response"/);
    assert.match(result.output,/ZOEBUILD_DEV_APPLICATION=FAILED_SERVER_STOPPING/);
    assert.doesNotMatch(result.output,/ZOEBUILD_DEV_APPLICATION=READY/);
    assert.equal(await probe(port),false);
  } finally {run.child.kill('SIGTERM');await rm(app.root,{force:true,recursive:true});}
});

test('launcher keeps admission closed through health check, retries transient read-only, then opens same child',async()=>{
 const app=await temporaryApp({transientHealth:true,holdHealth:true});const port=await freePort();const run=execWrapper(app,port);
 try{
  await until(()=>run.readOutput().includes('ZOEBUILD_DEV_INFRA=VERIFYING'));
  assert.equal(await (await fetch(`http://127.0.0.1:${port}/fixture-gate`)).text(),'closed\n');
  await writeFile(join(app.app,'release-health'),'yes');
  await until(()=>run.readOutput().includes('ZOEBUILD_DEV_APPLICATION=READY'));
  assert.match(run.readOutput(),/RECHECK_PASSED/);
  assert.equal(await (await fetch(`http://127.0.0.1:${port}/fixture-gate`)).text(),'ready\n');
  assert.equal((run.readOutput().match(/ZOEBUILD_DEV_LAUNCH=STARTING/g)||[]).length,1);
  run.child.kill('SIGTERM');assert.equal((await run.done).code,130);
 }finally{await writeFile(join(app.app,'release-health'),'yes');if(run.child.exitCode===null){run.child.kill('SIGTERM');await run.done;}await rm(app.root,{recursive:true,force:true});}
});

test('persistent transient startup retains owned editor with gate closed, Ctrl+C stops it',async()=>{
 const app=await temporaryApp({persistentTransient:true});const port=await freePort();const run=execWrapper(app,port);
 try{
  await until(()=>run.readOutput().includes('WAITING_TRANSIENT_INSPECTION_ADMISSION_CLOSED'));
  assert.equal(await (await fetch(`http://127.0.0.1:${port}/fixture-gate`)).text(),'closed\n');
  assert.doesNotMatch(run.readOutput(),/ZOEBUILD_DEV_APPLICATION=READY/);
  assert.equal(await probe(port),true);
  run.child.kill('SIGTERM');assert.equal((await run.done).code,130);
  assert.equal(await probe(port),false);
 }finally{if(run.child.exitCode===null){run.child.kill('SIGTERM');await run.done;}await rm(app.root,{recursive:true,force:true});}
});


test('route timeout retains same editor and closed gate until all routes pass after fresh health check',async()=>{
 const app=await temporaryApp({holdRoute:true});const port=await freePort();const run=execWrapper(app,port);
 try {
  await until(()=>run.readOutput().includes('WAITING_TRANSIENT_ROUTE_ADMISSION_CLOSED'),18000);
  assert.match(run.readOutput(),/"route":"start","ok":false,"status":null,"reason":"timeout"/);
  assert.equal(await (await fetch(`http://127.0.0.1:${port}/fixture-gate`)).text(),'closed\n');
  assert.doesNotMatch(run.readOutput(),/ZOEBUILD_DEV_APPLICATION=READY/);
  await writeFile(join(app.app,'release-route'),'yes');
  await until(()=>run.readOutput().includes('ZOEBUILD_DEV_ADMISSION=OPEN'),22000);
  assert.equal(await (await fetch(`http://127.0.0.1:${port}/fixture-gate`)).text(),'ready\n');
  assert.match(run.readOutput(),/RECHECKING_NATIVE_ROUTES/);
  assert.equal((run.readOutput().match(/ZOEBUILD_DEV_LAUNCH=STARTING/g)||[]).length,1);
  run.child.kill('SIGTERM');assert.equal((await run.done).code,130);
 } finally {if(run.child.exitCode===null){run.child.kill('SIGTERM');await run.done;}await rm(app.root,{recursive:true,force:true});}
});

test('persistent route timeout keeps editor alive and does not grant generation',async()=>{
 const app=await temporaryApp({holdRoute:true});const port=await freePort();const run=execWrapper(app,port);
 try {
  await until(()=>run.readOutput().includes('WAITING_TRANSIENT_ROUTE_ADMISSION_CLOSED'),18000);
  assert.equal(await probe(port),true);
  assert.equal(await (await fetch(`http://127.0.0.1:${port}/fixture-gate`)).text(),'closed\n');
  assert.doesNotMatch(run.readOutput(),/ZOEBUILD_DEV_APPLICATION=READY|ZOEBUILD_DEV_ADMISSION=OPEN/);
  run.child.kill('SIGTERM');assert.equal((await run.done).code,130);
 } finally {if(run.child.exitCode===null){run.child.kill('SIGTERM');await run.done;}await rm(app.root,{recursive:true,force:true});}
});
