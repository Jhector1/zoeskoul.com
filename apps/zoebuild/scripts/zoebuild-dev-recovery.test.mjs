import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { recoverMissingTunnels, verifyStartupHealth } from './zoebuild-dev-recovery.mjs';

const passed = {code:0,stdout:'STARTUP_INFRA_STATUS=PASS BROWSER_HMR_NOT_ASSERTED\n'};
for (const [name,before,allowed,after,attempted] of [
  ['healthy',passed,true,passed,false],
  ['missing ingress',{code:1,stdout:'RUNNER_TUNNEL_8080=MISSING\n'},true,passed,true],
  ['stopped accepted Runner',{code:1,stdout:'RUNNER_LIFECYCLE=MISSING\n'},true,passed,true],
  ['closed Runner gate',{code:1,stdout:'RUNNER_LIFECYCLE=RUNNER_ADMISSION_CLOSED\n'},true,passed,false],
  ['missing persistent native ingress',{code:1,stdout:'NATIVE_INGRESS_LIFECYCLE=MISSING\n'},true,passed,true],
  ['ingress identity conflict',{code:1,stdout:'NATIVE_INGRESS_LIFECYCLE=CONTAINER_IDENTITY_CONFLICT\nDB_TRANSPORT_STATE=RECOVERABLE\n'},true,passed,false],
  ['missing authority',{code:1,stdout:'VM_AUTHORITY_LISTENER_COUNT=0\n'},true,passed,true],
  ['missing native HTTPS forward',{code:1,stdout:'NATIVE_HTTPS_TUNNEL=MISSING\n'},true,passed,true],
  ['occupied unhealthy native HTTPS forward',{code:1,stdout:'NATIVE_HTTPS_TUNNEL=OCCUPIED_UNHEALTHY\n'},true,passed,false],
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

// Exercise the actual native HTTPS helper using isolated command and CA fixtures.
function nativeFixture(t, {mode='--prepare', ingress='VM_INGRESS_READY', identity='jean-VirtualBox|jean', relay='provisioned', forward='missing', healthy=false, inspectionError=false, postHealthy=true, ca=true}={}) {
  const dir=mkdtempSync(join(tmpdir(),'zoe-native-https-test-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  mkdirSync(join(dir,'.zoeskoul','origin-m4'),{recursive:true});
  if(ca)writeFileSync(join(dir,'.zoeskoul','origin-m4','ubuntu-root.crt'),'fixture CA',{mode:0o600});
  const stub=(name,source)=>writeFileSync(join(dir,name),'#!/bin/sh\nset -eu\n'+source+'\n',{mode:0o700});
  stub('lsof',`case "$2" in -iTCP:24443) p="$FORWARD";; *) exit 2;; esac\nif [ "$p" = missing ]; then exit 1; fi\nprintf 'p123\\nc%s\\n' "$p"`);
  stub('python3',`test "$3" = --check-listener\nif [ "$RELAY" = provisioned ]; then printf 'MAC_TLS_RELAY_LISTENER=PROVISIONED_UNVERIFIED'; elif [ "$RELAY" = wrong_marker ]; then printf 'unexpected'; else exit 1; fi`);
  stub('curl',`if [ "$HEALTHY" = yes ] || { [ "$POST_HEALTHY" = yes ] && [ -f "$FIXTURE/restored" ]; }; then\n case "$*" in *https://zoebuild-editor.localhost/*) printf 200;; *) printf 401;; esac\nelse printf 503; fi`);
  stub('ssh',`printf '%s\\n' "$*" >> "$FIXTURE/ssh.calls"\ncase "$*" in *' -L '*) : > "$FIXTURE/restored";; *'rows=$(ss'*) if [ "$INSPECTION_ERROR" = yes ]; then exit 1; fi; printf '%s' "$INGRESS";; *) printf '%s' "$IDENTITY";; esac`);
  const result=spawnSync(process.execPath,[helper,mode,'--native-https'],{cwd:dir,encoding:'utf8',timeout:10000,env:{...process.env,HOME:dir,PATH:dir+':'+process.env.PATH,FIXTURE:dir,NODE_ENV:'development',ZOEBUILD_EDITOR_ORIGIN:'https://zoebuild-editor.localhost',ZOEBUILD_APPLICATION_PREVIEW_ORIGIN:'https://localhost',RELAY:relay,FORWARD:forward,INGRESS:ingress,IDENTITY:identity,HEALTHY:healthy?'yes':'no',POST_HEALTHY:postHealthy?'yes':'no',INSPECTION_ERROR:inspectionError?'yes':'no'}});
  return {result,calls:existsSync(join(dir,'ssh.calls'))?readFileSync(join(dir,'ssh.calls'),'utf8'):'',restored:existsSync(join(dir,'restored'))};
}
for(const [name,options,marker,restored,code] of [
  ['healthy HTTPS', {healthy:true}, 'HEALTHY',false,0],
  ['healthy HTTPS without verified service', {healthy:true,relay:'missing'}, 'RELAY_UNAVAILABLE',false,1],
  ['existing VM ingress, missing local forward', {}, 'RESTORED',true,0],
  ['read-only missing forward', {mode:'--check'}, 'MISSING',false,1],
  ['missing VM ingress and local relay', {ingress:'VM_INGRESS_MISSING',relay:'missing'}, 'VM_INGRESS_MISSING',false,1],
  ['missing VM ingress behind existing SSH', {ingress:'VM_INGRESS_MISSING',forward:'ssh'}, 'VM_INGRESS_MISSING',false,1],
  ['VM listener conflict', {ingress:'VM_INGRESS_CONFLICT'}, 'VM_INGRESS_CONFLICT',false,1],
  ['unavailable VM inspection', {inspectionError:true}, 'VM_INGRESS_INSPECTION_UNAVAILABLE',false,1],
  ['wrong VM', {identity:'other|other'}, 'VM_IDENTITY_UNVERIFIED',false,1],
  ['missing Mac relay', {relay:'missing'}, 'RELAY_UNAVAILABLE',false,1],
  ['unverified Mac service marker', {relay:'wrong_marker'}, 'RELAY_UNAVAILABLE',false,1],
  ['unhealthy existing SSH', {forward:'ssh'}, 'EXISTING_FORWARD_PROBE_FAILED',false,1],
  ['unrelated process on forward port', {forward:'other'}, 'FORWARD_CONFLICT',false,1],
  ['post-forward HTTPS probe fails', {postHealthy:false}, 'NOT_VERIFIED',true,1],
]) test(`native HTTPS: ${name}`,t=>{
  const x=nativeFixture(t,options);
  assert.equal(x.result.status,code,x.result.stdout+'\n'+x.result.stderr);
  assert.match(x.result.stdout,new RegExp(`NATIVE_HTTPS_TUNNEL=${marker}(?:\\n|$)`));
  assert.equal(x.restored,restored);
  if(restored)assert.match(x.calls,/-L 127\.0\.0\.1:24443:127\.0\.0\.1:18443/);
  else assert.doesNotMatch(x.calls,/-L /);
});
test('native HTTPS missing CA never creates forward',t=>{const x=nativeFixture(t,{ca:false});assert.equal(x.result.status,1);assert.equal(x.calls,'');assert.equal(x.restored,false);});
for(const state of ['VM_IDENTITY_UNVERIFIED','VM_INGRESS_CONFLICT']) test(`monitor blocks repair on native ${state} even with recoverable DB`,async()=>{
  const before={code:1,stdout:`NATIVE_HTTPS_TUNNEL=${state}\nDB_TRANSPORT_STATE=RECOVERABLE\n`};let count=0;
  assert.equal(await recoverMissingTunnels({check:async()=>before,prepare:async()=>{count++;return passed},mayRecover:()=>true,report:()=>{}}),before);assert.equal(count,0);
});
test('native ingress inspection unavailable is reconfirmed without mutation',async()=>{
  const before={code:1,stdout:'NATIVE_HTTPS_TUNNEL=VM_INGRESS_INSPECTION_UNAVAILABLE\nDB_TRANSPORT_STATE=RECOVERABLE\n'};let reads=0,repairs=0;
  assert.equal(await recoverMissingTunnels({check:async()=>{reads++;return before},prepare:async()=>{repairs++;return passed},mayRecover:()=>true,report:()=>{}}),before);assert.equal(reads,2);assert.equal(repairs,0);
});

// Actual GEN13C failure pair: read-only reconfirmation, never forced repair.
const gen13Transient={code:1,stdout:'RUNNER_LIFECYCLE=COMMAND_FAILED_DOCKER\nNATIVE_HTTPS_PROBE=PREVIEW STATUS=000 CURL_EXIT=28 ATTEMPT=1\nNATIVE_HTTPS_TUNNEL=EXISTING_FORWARD_PROBE_FAILED\n'};
for(const [name,first,second,reads] of [
 ['exact failure pair clears',gen13Transient,passed,1],
 ['persistent observation stays failed',gen13Transient,gen13Transient,1],
 ['hard secret mismatch',{...gen13Transient,stdout:gen13Transient.stdout+'AUTHORITY_SECRET_COMPARE=FAIL_MISMATCH\n'},passed,0],
 ['forward conflict',{...gen13Transient,stdout:gen13Transient.stdout+'NATIVE_HTTPS_FORWARD_STATE=CONFLICT\n'},passed,0],
 ['certificate failure',{...gen13Transient,stdout:gen13Transient.stdout+'NATIVE_HTTPS_TUNNEL=CA_UNVERIFIED\n'},passed,0],
])test(`GEN13C startup ${name}`,async()=>{
 let n=0;const result=await verifyStartupHealth({prepare:async()=>first,check:async()=>{n++;return second;},mayRecover:()=>true,report:()=>{}});
 assert.equal(n,reads);assert.equal(result,reads?second:first);
});
test('GEN13C monitor persistent Docker error never replaces existing transport',async()=>{
 let reads=0,repairs=0;const result=await recoverMissingTunnels({check:async()=>{reads++;return gen13Transient;},prepare:async()=>{repairs++;return passed;},mayRecover:()=>true,report:()=>{}});
 assert.equal(reads,2);assert.equal(repairs,0);assert.equal(result,gen13Transient);
});
