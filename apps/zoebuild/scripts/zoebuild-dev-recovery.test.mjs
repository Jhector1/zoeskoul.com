import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { recoverMissingTunnels, verifyStartupHealth } from './zoebuild-dev-recovery.mjs';

const passed = {code:0,stdout:'STARTUP_INFRA_STATUS=PASS BROWSER_HMR_NOT_ASSERTED\n'};
for (const [name,before,allowed,after,attempted] of [
  ['healthy',passed,true,passed,false],
  ['missing ingress',{code:1,stdout:'RUNNER_TUNNEL_8080=MISSING\n'},true,passed,true],
  ['missing authority',{code:1,stdout:'VM_AUTHORITY_LISTENER_COUNT=0\n'},true,passed,true],
  ['unavailable inspection',{code:1,stdout:'VM_AUTHORITY_LISTENER_COUNT=UNAVAILABLE\n'},true,passed,false],
  ['occupied unhealthy listener',{code:1,stdout:'VM_AUTHORITY_LISTENER_COUNT=1\nVM_33004_HTTP=000\n'},true,passed,false],
  ['shutdown',{code:1,stdout:'RUNNER_TUNNEL_8080=MISSING\n'},false,passed,false],
  ['failed recovery',{code:1,stdout:'VM_AUTHORITY_LISTENER_COUNT=0\n'},true,{code:1,stdout:'STARTUP_INFRA_STATUS=FAIL\n'},true],
]) test(`monitor: ${name}`,async()=>{
  let calls=0;const log=[];
  const result=await recoverMissingTunnels({check:async()=>before,prepare:async()=>{calls++;return after;},mayRecover:()=>allowed,report:v=>log.push(v)});
  assert.equal(calls,attempted?1:0);
  assert.equal(result,attempted?after:before);
  if(attempted) assert.equal(log.at(-1),`ZOEBUILD_DEV_MONITOR_RECOVERY=${after.code===0?'VERIFIED':'NOT_VERIFIED'}`);
});

// A failed health probe must not be interpreted as a missing listener.
const transient = {code:1,stdout:'MAC_3004_PROBE_EXIT=28\nSSH_DEV_VM=FAIL_INSPECTION_UNAVAILABLE\n'};
const mismatch = {code:1,stdout:'SSH_DEV_VM=FAIL_UNEXPECTED_IDENTITY\n'};
const missing = {code:1,stdout:'VM_AUTHORITY_LISTENER_COUNT=0\n'};
for (const [name,first,second,allowed,checks,repairs,expected] of [
  ['transient clears',transient,passed,true,2,0,passed],
  ['transient persists',transient,transient,true,2,0,transient],
  ['missing confirmed after recheck',transient,missing,true,2,1,passed],
  ['unexpected identity',mismatch,passed,true,1,0,mismatch],
  ['identity changes on recheck',transient,mismatch,true,2,0,mismatch],
  ['shutdown before recheck',transient,passed,false,1,0,transient],
  ['mixed uncertain and missing', {...transient,stdout:transient.stdout+missing.stdout}, transient,true,2,0,transient],
]) test(`monitor reconfirmation: ${name}`,async()=>{
  let reads=0, writes=0;
  const log=[];
  const result=await recoverMissingTunnels({check:async()=>++reads===1?first:second,
    prepare:async()=>{writes++;return passed;},mayRecover:()=>allowed,report:v=>log.push(v)});
  assert.equal(reads,checks);assert.equal(writes,repairs);assert.equal(result,expected);
  if(checks===2) assert.match(log[0],/RECHECK_TRANSIENT_FAILURE/);
});

const runnerUnavailable = {code:1,stdout:'RUNNER_UID1001=PASS\nRUNNER_AUTHORITY_PROBE=FAILED\nAUTHORITY_SECRET_COMPARE=FAIL_UNAVAILABLE\n'};
const hardMismatch = {code:1,stdout:runnerUnavailable.stdout+'AUTHORITY_SECRET_COMPARE=FAIL_MISMATCH\n'};
const hardEndpoint = {code:1,stdout:runnerUnavailable.stdout+'RUNNER_AUTHORITY_ENDPOINT=FAIL_UNEXPECTED\n'};
for (const [name,first,second,allowed,checks,expected] of [
  ['healthy',passed,passed,true,0,passed],
  ['runner probe recovers',runnerUnavailable,passed,true,1,passed],
  ['runner probe remains incomplete',runnerUnavailable,runnerUnavailable,true,1,runnerUnavailable],
  ['secret mismatch refuses retry',hardMismatch,passed,true,0,hardMismatch],
  ['unexpected endpoint refuses retry',hardEndpoint,passed,true,0,hardEndpoint],
  ['wrong VM refuses retry',mismatch,passed,true,0,mismatch],
  ['shutdown refuses retry',runnerUnavailable,passed,false,0,runnerUnavailable],
  ['confirmed missing after prepare is not retried',missing,passed,true,0,missing],
]) test(`startup reconfirmation: ${name}`,async()=>{
  let preparations=0, reads=0;
  const result=await verifyStartupHealth({prepare:async()=>{preparations++;return first;},
    check:async()=>{reads++;return second;},mayRecover:()=>allowed,report:()=>{}});
  assert.equal(preparations,1);assert.equal(reads,checks);assert.equal(result,expected);
});
test('monitor reconfirms incomplete Runner probe without replacing tunnels',async()=>{
  let reads=0, repairs=0;
  const result=await recoverMissingTunnels({check:async()=>++reads===1?runnerUnavailable:passed,
    prepare:async()=>{repairs++;return passed;},mayRecover:()=>true,report:()=>{}});
  assert.equal(reads,2);assert.equal(repairs,0);assert.equal(result,passed);
});

// Execute the actual ingress helper against isolated command stubs. Never SSH
// or contact real ports from this test; the absolute Node path runs the helper.
const helper=fileURLToPath(new URL('./zoebuild-runner-tunnel-ensure.mjs',import.meta.url));
function fixture(t, {listener='missing',http='200',identity='jean-VirtualBox|jean',env='development',mode='--prepare',base='http://runner.localhost:8080',inspectError=false}={}){
  const dir=mkdtempSync(join(tmpdir(),'zoe-tunnel-test-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const stub=(name,text)=>writeFileSync(join(dir,name),'#!/bin/sh\nset -eu\n'+text+'\n',{mode:0o700});
  stub('lsof',`if [ "$INSPECT_ERROR" = yes ]; then echo inspection-failed >&2; exit 1; fi\nif [ -f "$FIXTURE/restored" ]; then printf 'p123\\ncssh\\n'; elif [ "$LISTENER" = missing ]; then exit 1; else printf 'p123\\nc%s\\n' "$LISTENER"; fi`);
  stub('curl',`printf '%s' "$HTTP"`);
  stub('ssh',`printf '%s\\n' "$*" >> "$FIXTURE/ssh.calls"\ncase " $* " in *' -L '*) : > "$FIXTURE/restored";; *) printf '%s' "$IDENTITY";; esac`);
  const result=spawnSync(process.execPath,[helper,mode],{cwd:dir,encoding:'utf8',timeout:10000,env:{...process.env,PATH:dir+':'+process.env.PATH,FIXTURE:dir,LISTENER:listener,HTTP:http,IDENTITY:identity,NODE_ENV:env,RUNNER_BASE_URL:base,INSPECT_ERROR:inspectError?'yes':'no'}});
  return {result,calls:existsSync(join(dir,'ssh.calls'))?readFileSync(join(dir,'ssh.calls'),'utf8'):'',restored:existsSync(join(dir,'restored'))};
}
test('ingress check missing: never creates a tunnel',t=>{const x=fixture(t,{mode:'--check'});assert.equal(x.result.status,1);assert.match(x.result.stdout,/RUNNER_TUNNEL_8080=MISSING/);assert.equal(x.calls,'');});
test('ingress prepare: verifies VM and creates loopback-only tunnel',t=>{const x=fixture(t);assert.equal(x.result.status,0);assert.equal(x.restored,true);assert.match(x.calls,/-L 127\.0\.0\.1:8080:127\.0\.0\.1:80/);assert.match(x.calls,/StrictHostKeyChecking=yes/);assert.match(x.result.stdout,/RESTORED_AND_HTTP_RESPONDING/);});
test('ingress healthy: reuses existing listener',t=>{const x=fixture(t,{listener:'ssh'});assert.equal(x.result.status,0);assert.equal(x.calls,'');assert.match(x.result.stdout,/REUSED_HEALTHY_EXISTING/);});
test('ingress existing unhealthy SSH: never replaces',t=>{const x=fixture(t,{listener:'ssh',http:'503'});assert.equal(x.result.status,1);assert.equal(x.calls,'');});
test('ingress non-SSH occupant: refuses',t=>{const x=fixture(t,{listener:'other'});assert.equal(x.result.status,1);assert.equal(x.calls,'');});
test('ingress wrong VM: no forwarding',t=>{const x=fixture(t,{identity:'other|other'});assert.equal(x.result.status,1);assert.equal(x.restored,false);assert.doesNotMatch(x.calls,/-L /);});
test('ingress failed inspection: no forwarding',t=>{const x=fixture(t,{inspectError:true});assert.equal(x.result.status,1);assert.equal(x.calls,'');});
test('ingress production: refuses',t=>{const x=fixture(t,{env:'production'});assert.equal(x.result.status,1);assert.equal(x.calls,'');});
test('ingress failed post-repair HTTP: no success',t=>{const x=fixture(t,{http:'404'});assert.equal(x.result.status,1);assert.equal(x.restored,true);assert.doesNotMatch(x.result.stdout,/RESTORED_AND_HTTP_RESPONDING/);});
test('ingress nondefault URL: no forwarding',t=>{const x=fixture(t,{base:'https://example.invalid'});assert.equal(x.result.status,0);assert.equal(x.calls,'');assert.match(x.result.stdout,/SKIPPED_NON_DEFAULT_RUNNER/);});
