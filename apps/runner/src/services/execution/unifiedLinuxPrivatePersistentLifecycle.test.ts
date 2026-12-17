import { describe, it } from 'vitest';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import {openPrivatePersistentProfile,resolvePrivateProfileSelection} from './unifiedLinuxPrivateProfileSelection.js';
import { UnifiedLinuxPrivatePersistentLifecycle } from './unifiedLinuxPrivatePersistentLifecycle.js';
import { environmentScopeKey, planPersistentEnvironmentLifecycle, type PersistentEnvironmentRecord, type EnvironmentScope } from './unifiedLinuxAdmission.js';
import { linuxCapabilities, type LinuxPolicy } from './unifiedLinuxPolicy.js';
import { privatePersistentAdminAck } from './unifiedLinuxPrivatePersistentProfile.js';
const scope={tenantId:'private-test',actorId:'owner',workspaceId:'workspace'};
const id='a'.repeat(64);
const key=createHash('sha256').update(environmentScopeKey(scope)).digest('hex');
function policy(admin=false):LinuxPolicy{return {capabilities:Object.fromEntries(linuxCapabilities.map(k=>[k,k==='persistentStorage'||(admin&&['administrator','rootSafePersistence'].includes(k))])) as LinuxPolicy['capabilities'],limits:{maxTerminals:2,memoryMiB:512,cpuMillicores:500,pids:admin?256:64,diskMiB:512,idleMinutes:10,lifetimeMinutes:60}};}
async function fixture(test:(f:ReturnType<typeof setup>)=>Promise<void>){
 const config={NODE_ENV:'development',RUNNER_EXECUTION_POOL:'zoeskoul-learning',ZOESKOUL_LEARNING_PERSISTENT_PRIVATE_PROOF:'true',ZOESKOUL_LEARNING_PERSISTENT_PRIVATE_ADMIN_ACK:privatePersistentAdminAck,ZOESKOUL_LEARNING_PRIVATE_LIFECYCLE_ACK:'OPERATOR_ONLY_NO_PUBLIC_ADMISSION'};
 const previous=Object.fromEntries(Object.keys(config).map(k=>[k,process.env[k]]));Object.assign(process.env,config);
 const root=realpathSync(mkdtempSync(join(tmpdir(),'zoe-v18d1-')));
 try{await test(setup(root));}finally{rmSync(root,{recursive:true,force:true});for(const [k,v] of Object.entries(previous)){if(v===undefined)delete process.env[k];else process.env[k]=v;}}
}
function setup(root:string){
 let observed:'running'|'stopped'|'absent'|'unknown'='absent',creates=0,starts=0,stops=0,authorized=true,quiescent=true;
 const path=join(root,key+'.json');
 const record=():PersistentEnvironmentRecord=>JSON.parse(readFileSync(path,'utf8')).record;
 const provider={
   inspect:async(r:PersistentEnvironmentRecord)=>observed==='absent'||observed==='unknown'?observed:r.resourceId===id?observed:'unknown' as const,
   create:async(r:PersistentEnvironmentRecord)=>{creates++;assert.equal(r.state,'allocating');assert.equal(record().state,'allocating');assert.equal(record().resourceId,null);observed='stopped';return id;},
   start:async(r:PersistentEnvironmentRecord)=>{starts++;assert.equal(r.resourceId,id);assert.equal(record().resourceId,id);assert.equal(record().state,'starting');observed='running';},
   stop:async(r:PersistentEnvironmentRecord)=>{stops++;assert.equal(record().state,'stopping');assert.equal(r.resourceId,id);observed='stopped';},
 };
 const make=(providerId='private-test')=>new UnifiedLinuxPrivatePersistentLifecycle(root,providerId,provider,(s:EnvironmentScope)=>{assert.deepEqual(s,scope);if(!authorized)throw Error('DENIED');},()=>{if(!quiescent)throw Error('ACTIVE_WORK');});
 return {root,path,record,provider,make,counts:()=>[creates,starts,stops],setObserved:(v:typeof observed)=>{observed=v;},revoke:()=>{authorized=false;},busy:()=>{quiescent=false;}};
}
describe('private persistent lifecycle journal',()=>{
 for(const admin of [false,true])it(`retains exact ${admin?'administrator':'standard'} ID across stop and controller reconstruction`,()=>fixture(async f=>{
  const p=policy(admin);const first=await f.make().open(scope,p);assert.equal(first.action,'created');assert.equal(first.record.resourceId,id);
  const reused=await f.make().open(scope,p);assert.equal(reused.action,'resumed');assert.equal(reused.record.generation,first.record.generation);assert.deepEqual(f.counts(),[1,1,0]);
  const stopped=await f.make().stop(scope,p,id);assert.equal(stopped.state,'stopped');assert.equal(stopped.resourceId,id);
  const again=await f.make().open(scope,p);assert.equal(again.record.resourceId,id);assert.equal(again.record.generation,first.record.generation);assert.deepEqual(f.counts(),[1,2,1]);assert.deepEqual(readdirSync(f.root),[key+'.json']);
 }));
 it('does not create a replacement for a missing registered resource',()=>fixture(async f=>{await f.make().open(scope,policy());f.setObserved('absent');await assert.rejects(f.make().open(scope,policy()));assert.deepEqual(f.counts(),[1,1,0]);assert.equal(f.record().resourceId,id);}));
 it('retains an ambiguous allocation and refuses a second allocation',()=>fixture(async f=>{f.provider.create=async()=>{throw Error('CREATE_LOST');};await assert.rejects(f.make().open(scope,policy()),/CREATE_LOST/);assert.equal(f.record().state,'allocating');assert.equal(f.record().resourceId,null);await assert.rejects(f.make().open(scope,policy()));assert.equal(f.record().state,'allocating');}));
 it('never treats a failed first boot as ready merely because Docker is running',()=>fixture(async f=>{f.provider.start=async()=>{f.setObserved('running');throw Error('READINESS_LOST');};await assert.rejects(f.make().open(scope,policy()),/READINESS_LOST/);assert.equal(f.record().state,'starting');await assert.rejects(f.make().open(scope,policy()),/PRIVATE_START_RECOVERY_REQUIRED/);}));
 it('rejects policy changes instead of replacing an existing container',()=>fixture(async f=>{await f.make().open(scope,policy());await assert.rejects(f.make().open(scope,policy(true)),/PRIVATE_POLICY_OR_PROVIDER_CHANGED/);assert.deepEqual(f.counts(),[1,1,0]);}));
 it('rejects provider changes',()=>fixture(async f=>{await f.make().open(scope,policy());await assert.rejects(f.make('other').open(scope,policy()),/PRIVATE_POLICY_OR_PROVIDER_CHANGED/);}));
 it('requires an exact immutable ID for stop',()=>fixture(async f=>{await f.make().open(scope,policy());await assert.rejects(f.make().stop(scope,policy(),'b'.repeat(64)),/PRIVATE_STOP_IDENTITY_MISMATCH/);assert.deepEqual(f.counts(),[1,1,0]);}));
 it('does not stop during active work',()=>fixture(async f=>{await f.make().open(scope,policy());f.busy();await assert.rejects(f.make().stop(scope,policy(),id),/ACTIVE_WORK/);assert.deepEqual(f.counts(),[1,1,0]);}));
 it('requires external authority before any operation',()=>fixture(async f=>{f.revoke();await assert.rejects(f.make().open(scope,policy()),/DENIED/);assert.deepEqual(f.counts(),[0,0,0]);}));
 it('serializes competing controllers with exclusive scope lock',()=>fixture(async f=>{let release!:()=>void;let entered!:()=>void;const ready=new Promise<void>(r=>{entered=r;});const gate=new Promise<void>(r=>{release=r;});const original=f.provider.create;f.provider.create=async r=>{entered();await gate;return original(r);};const first=f.make().open(scope,policy());await ready;try{await assert.rejects(f.make().open(scope,policy()),/EEXIST/);}finally{release();await first;}assert.deepEqual(f.counts(),[1,1,0]);}));
 it('does not steal a crash-left lock',()=>fixture(async f=>{writeFileSync(join(f.root,key+'.lock'),'abandoned',{mode:0o600});await assert.rejects(f.make().open(scope,policy()),/EEXIST/);assert.deepEqual(f.counts(),[0,0,0]);}));
 it('fails closed on corrupt record',()=>fixture(async f=>{writeFileSync(f.path,'broken',{mode:0o600});await assert.rejects(f.make().open(scope,policy()));assert.deepEqual(f.counts(),[0,0,0]);}));
 it('reconciles an externally stopped exact container without replacing it',()=>fixture(async f=>{await f.make().open(scope,policy());f.setObserved('stopped');const result=await f.make().open(scope,policy());assert.equal(result.record.resourceId,id);assert.deepEqual(f.counts(),[1,2,0]);}));
 it('rejects production even if private acknowledgement remains configured',()=>fixture(async f=>{process.env.NODE_ENV='production';await assert.rejects(f.make().open(scope,policy()));assert.deepEqual(f.counts(),[0,0,0]);}));
 it('does not change public admission quota or root gates',()=>fixture(async()=>{const evidence={providerId:'private-test',backend:'docker' as const,scopeLeaseHeld:true,registryReadVerified:true,hardQuotaVerified:false,nonRootIsolationVerified:false,durableFilesystemVerified:false,observed:'scope_absent' as const};assert.deepEqual(planPersistentEnvironmentLifecycle(scope,policy(),[],evidence,'open'),{action:'blocked',reason:'PERSISTENCE_EVIDENCE_UNVERIFIED'});assert.deepEqual(planPersistentEnvironmentLifecycle(scope,policy(true),[],evidence,'open'),{action:'blocked',reason:'ROOT_PERSISTENCE_NOT_IMPLEMENTED'});}));

 it('durably reserves terminal slots; disconnect is not exit',()=>fixture(async f=>{
  const p=policy();await f.make().open(scope,p);let done=false;let disconnected=0;
  Object.assign(f.provider,{terminal:async()=>({stream:new PassThrough(),resize:async()=>{},disconnect:()=>{disconnected++;},exited:async()=>done})});
  const t=await f.make().attachTerminal(scope,p,id);t.disconnect();assert.equal(disconnected,1);assert.equal(await t.exited(),false);
  await assert.rejects(f.make().stop(scope,p,id),/PRIVATE_ACTIVE_TERMINALS/);assert.equal(await f.make().idleStop(scope,p,id),null);
  done=true;assert.equal(await t.exited(),true);assert.equal(await t.exited(),true);assert.equal((await f.make().stop(scope,p,id)).state,'stopped');
 }));
 it('enforces max terminal reservations across controller instances',()=>fixture(async f=>{
  const p=policy();await f.make().open(scope,p);Object.assign(f.provider,{terminal:async()=>({stream:new PassThrough(),resize:async()=>{},disconnect:()=>{},exited:async()=>true})});
  const a=await f.make().attachTerminal(scope,p,id),b=await f.make().attachTerminal(scope,p,id);
  await assert.rejects(f.make().attachTerminal(scope,p,id),/PRIVATE_TERMINAL_LIMIT/);await a.exited();await b.exited();
  const c=await f.make().attachTerminal(scope,p,id);await c.exited();
 }));
 it('retains ambiguous terminal launch reservation and blocks stop',()=>fixture(async f=>{
  const p=policy();await f.make().open(scope,p);Object.assign(f.provider,{terminal:async()=>{throw Error('LAUNCH_LOST');}});
  await assert.rejects(f.make().attachTerminal(scope,p,id),/LAUNCH_LOST/);await assert.rejects(f.make().stop(scope,p,id),/PRIVATE_ACTIVE_TERMINALS/);
 }));
 it('does not stop before the trusted idle deadline, stops retained ID when due',()=>fixture(async f=>{
  const p=policy();await f.make().open(scope,p);assert.equal(await f.make().idleStop(scope,p,id),null);
  const envelope=JSON.parse(readFileSync(f.path,'utf8'));envelope.activity.lastActivityAt=Date.now()-p.limits.idleMinutes*60_000-100;writeFileSync(f.path,JSON.stringify(envelope)+'\n');
  assert.equal((await f.make().idleStop(scope,p,id))?.resourceId,id);assert.equal(f.record().state,'stopped');assert.deepEqual(f.counts(),[1,1,1]);
 }));
 it('idle shutdown still requires trusted background-work quiescence',()=>fixture(async f=>{
  const p=policy();await f.make().open(scope,p);const envelope=JSON.parse(readFileSync(f.path,'utf8'));envelope.activity.lastActivityAt=0;writeFileSync(f.path,JSON.stringify(envelope)+'\n');f.busy();
  await assert.rejects(f.make().idleStop(scope,p,id),/ACTIVE_WORK/);assert.equal(f.record().state,'running');
 }));
 it('rejects corrupt durable activity instead of losing reservations',()=>fixture(async f=>{
  const p=policy();await f.make().open(scope,p);const envelope=JSON.parse(readFileSync(f.path,'utf8'));envelope.activity.terminalLeases=['invalid'];writeFileSync(f.path,JSON.stringify(envelope)+'\n');
  await assert.rejects(f.make().stop(scope,p,id),/PRIVATE_ACTIVITY_INVALID/);
 }));
 it('does not infer idle evidence for a V1 journal',()=>fixture(async f=>{
  const p=policy();await f.make().open(scope,p);writeFileSync(f.path,JSON.stringify({version:1,record:f.record()})+'\n');assert.equal(await f.make().idleStop(scope,p,id),null);assert.equal((await f.make().open(scope,p)).record.resourceId,id);
 }));
 it('rejects administrator program helper and mismatched terminal identity',()=>fixture(async f=>{
  const p=policy(true);await f.make().open(scope,p);await assert.rejects(f.make().attachTerminal(scope,p,id,{path:'main.py',expectedRevision:'bad'}),/PERSISTENT_ADMIN_PROGRAM_UNAVAILABLE/);await assert.rejects(f.make().attachTerminal(scope,p,'b'.repeat(64)),/PRIVATE_TERMINAL_IDENTITY_MISMATCH/);
 }));
 it('resolves independent stable profile scopes without granting privileges',()=>fixture(async()=>{
  const authorize=(_:EnvironmentScope,m:'standard'|'administrator')=>policy(m==='administrator');
  const a=resolvePrivateProfileSelection(scope,'standard',authorize),b=resolvePrivateProfileSelection(scope,'administrator',authorize);
  assert.notEqual(a.scope.workspaceId,b.scope.workspaceId);assert.deepEqual(a,resolvePrivateProfileSelection(scope,'standard',authorize));
  assert.notEqual(a.scope.workspaceId,resolvePrivateProfileSelection({...scope,actorId:'other'},'standard',authorize).scope.workspaceId);
  assert.throws(()=>resolvePrivateProfileSelection(scope,'administrator',()=>policy()),/PRIVATE_PROFILE_POLICY_MISMATCH/);
  assert.throws(()=>resolvePrivateProfileSelection(scope,'administrator',()=>{throw Error('DENIED');}),/DENIED/);
  assert.throws(()=>resolvePrivateProfileSelection(scope,'root',authorize),/PRIVATE_PROFILE_INVALID/);
 }));
 it('switches between two durable records without reallocating either',()=>fixture(async f=>{
  const resources=new Map<string,{id:string,state:'running'|'stopped'}>();let creates=0;
  const provider={inspect:async(r:PersistentEnvironmentRecord)=>resources.get(environmentScopeKey(r.scope))?.state??'absent' as const,
   create:async(r:PersistentEnvironmentRecord)=>{const id=(++creates).toString(16).padStart(64,'0');resources.set(environmentScopeKey(r.scope),{id,state:'stopped'});return id;},
   start:async(r:PersistentEnvironmentRecord)=>{const x=resources.get(environmentScopeKey(r.scope))!;assert.equal(x.id,r.resourceId);x.state='running';},
   stop:async(r:PersistentEnvironmentRecord)=>{const x=resources.get(environmentScopeKey(r.scope))!;assert.equal(x.id,r.resourceId);x.state='stopped';}};
  const controller=()=>new UnifiedLinuxPrivatePersistentLifecycle(f.root,'private-test',provider,()=>{},()=>{});
  const authorize=(_:EnvironmentScope,m:'standard'|'administrator')=>policy(m==='administrator');
  const a=await openPrivatePersistentProfile(controller(),scope,'standard',authorize),b=await openPrivatePersistentProfile(controller(),scope,'administrator',authorize);
  assert.notEqual(a.record.resourceId,b.record.resourceId);assert.equal((await openPrivatePersistentProfile(controller(),scope,'standard',authorize)).record.resourceId,a.record.resourceId);assert.equal((await openPrivatePersistentProfile(controller(),scope,'administrator',authorize)).record.resourceId,b.record.resourceId);assert.equal(creates,2);
 }));
});
