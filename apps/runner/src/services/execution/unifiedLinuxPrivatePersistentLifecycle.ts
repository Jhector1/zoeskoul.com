import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { environmentScopeKey, persistentEnvironmentSpec, planPrivatePersistentDockerLifecycle, type EnvironmentScope, type PersistentEnvironmentRecord, type PersistentEnvironmentEvidence } from './unifiedLinuxAdmission.js';
import type { UnifiedLinuxTerminal, UnifiedPythonProgram } from './unifiedLinuxEnvironmentManager.js';
import { privatePersistentProfile } from './unifiedLinuxPrivatePersistentProfile.js';
import { linuxCapabilities, linuxLimits, type LinuxPolicy } from './unifiedLinuxPolicy.js';

// Reuse the existing provider; no public routes or destructive API.
type FullProvider = import('./unifiedLinuxOfflineDockerRuntime.js').PersistentLinuxProvider;
type Provider = Pick<FullProvider,'inspect'|'create'|'start'|'stop'> & Partial<Pick<FullProvider,'terminal'>>;
type Activity = Readonly<{lastActivityAt:number;terminalLeases:readonly string[]}>;
const validLease=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
function checkedActivity(value:unknown,record:PersistentEnvironmentRecord):Activity {
  const a=value as Activity;
  if(!a||typeof a!=='object'||Object.keys(a).length!==2||!Number.isSafeInteger(a.lastActivityAt)||a.lastActivityAt<0||!Array.isArray(a.terminalLeases)||a.terminalLeases.length>record.policy.limits.maxTerminals||!a.terminalLeases.every(validLease)||new Set(a.terminalLeases).size!==a.terminalLeases.length)throw Error('PRIVATE_ACTIVITY_INVALID');
  if(a.terminalLeases.length&&record.state!=='running')throw Error('PRIVATE_ACTIVITY_STATE_INVALID');
  return Object.freeze({lastActivityAt:a.lastActivityAt,terminalLeases:Object.freeze([...a.terminalLeases])});
}
const emptyActivity=():Activity=>({lastActivityAt:Date.now(),terminalLeases:[]});
type Authority = (scope:EnvironmentScope,policy:LinuxPolicy)=>void;
const maxBytes=8192;
const digest=(scope:EnvironmentScope)=>createHash('sha256').update(environmentScopeKey(scope)).digest('hex');
const samePolicy=(a:LinuxPolicy,b:LinuxPolicy)=>linuxCapabilities.every(k=>a.capabilities[k]===b.capabilities[k])&&linuxLimits.every(k=>a.limits[k]===b.limits[k]);
function freezeRecord(record:PersistentEnvironmentRecord):PersistentEnvironmentRecord {
  persistentEnvironmentSpec(record);
  return Object.freeze({...record,scope:Object.freeze({...record.scope}),policy:Object.freeze({capabilities:Object.freeze({...record.policy.capabilities}),limits:Object.freeze({...record.policy.limits})})});
}
/** Private durable local-filesystem journal. Lock files intentionally survive a
 * process crash: never steal them, guess PID liveness or adopt a resource by name.
 * Operator recovery of abandoned locks is not implemented. Use a dedicated 0700
 * directory outside all guests, no concurrent external writers, local filesystem. */
class ScopeJournal {
  constructor(private readonly root:string){this.checkRoot();}
  private checkRoot(){
    if(!isAbsolute(this.root)||resolve(this.root)!==this.root||realpathSync(this.root)!==this.root)throw Error('PRIVATE_JOURNAL_ROOT_INVALID');
    const s=lstatSync(this.root);
    if(!s.isDirectory()||s.uid!==process.getuid?.()||(s.mode&0o777)!==0o700)throw Error('PRIVATE_JOURNAL_ROOT_UNSAFE');
  }
  private syncRoot(){const fd=openSync(this.root,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);try{fsyncSync(fd);}finally{closeSync(fd);}}
  async locked<T>(scope:EnvironmentScope,operation:(read:()=>PersistentEnvironmentRecord|undefined,write:(record:PersistentEnvironmentRecord,activity?:Activity)=>void,activity:()=>Activity|undefined)=>Promise<T>):Promise<T>{
    this.checkRoot(); const key=digest(scope),lock=join(this.root,key+'.lock'),path=join(this.root,key+'.json');
    const lockFd=openSync(lock,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
    const lockStat=fstatSync(lockFd);
    let held=true;
    const check=()=>{this.checkRoot();const s=lstatSync(lock);if(!held||s.dev!==lockStat.dev||s.ino!==lockStat.ino||s.nlink!==1||s.uid!==process.getuid?.()||(s.mode&0o777)!==0o600)throw Error('PRIVATE_JOURNAL_LOCK_LOST');};
    const readEnvelope=()=>{
      check();let fd:number;
      try{fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return undefined;throw e;}
      try{const s=fstatSync(fd);if(!s.isFile()||s.uid!==process.getuid?.()||s.nlink!==1||(s.mode&0o777)!==0o600||s.size<1||s.size>maxBytes)throw Error('PRIVATE_JOURNAL_RECORD_UNSAFE');
        const bytes=readFileSync(fd);if(bytes.length!==s.size)throw Error('PRIVATE_JOURNAL_RECORD_CHANGED');
        const value=JSON.parse(bytes.toString('utf8'));if(![1,2].includes(value.version)||!value.record)throw Error('PRIVATE_JOURNAL_RECORD_INVALID');
        const record=freezeRecord(value.record);if(digest(record.scope)!==key)throw Error('PRIVATE_JOURNAL_SCOPE_MISMATCH');
        // V1 records have no idle evidence. A V2 record always has valid activity.
        return {record,activity:value.version===2?checkedActivity(value.activity,record):undefined};
      }finally{closeSync(fd);}
    };
    const read=()=>readEnvelope()?.record;
    const activity=()=>readEnvelope()?.activity;
    const write=(record:PersistentEnvironmentRecord,updated?:Activity)=>{
      check();const next=freezeRecord(record),previous=readEnvelope(),old=previous?.record;if(digest(next.scope)!==key)throw Error('PRIVATE_JOURNAL_SCOPE_MISMATCH');
      if(old&&(old.generation!==next.generation||old.providerId!==next.providerId||old.backend!==next.backend||!samePolicy(old.policy,next.policy)||(old.resourceId!==null&&old.resourceId!==next.resourceId)))throw Error('PRIVATE_JOURNAL_IDENTITY_CHANGED');
      const a=checkedActivity(updated??previous?.activity??emptyActivity(),next);
      const bytes=JSON.stringify({version:2,record:next,activity:a})+'\n';if(Buffer.byteLength(bytes)>maxBytes)throw Error('PRIVATE_JOURNAL_RECORD_TOO_LARGE');
      const tmp=join(this.root,key+'.'+randomUUID()+'.tmp');const fd=openSync(tmp,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
      try{writeFileSync(fd,bytes,'utf8');fsyncSync(fd);}finally{closeSync(fd);}
      check();renameSync(tmp,path);this.syncRoot();
    };
    try{fsyncSync(lockFd);this.syncRoot();return await operation(read,write,activity);}
    finally{try{check();unlinkSync(lock);this.syncRoot();}finally{held=false;closeSync(lockFd);}}
  }
}
/** Unwired operator-only proof. Authority must independently enforce scope
 * ownership, legacy exclusion, executor identity and operator access. All calls
 * for a scope must use the same journal and terminal reservation path. The trusted
 * caller must verify quiescence including background jobs outside PTYs.
 * Never use this as public admission or hard quota/lifetime enforcement. */
export class UnifiedLinuxPrivatePersistentLifecycle {
  private readonly journal:ScopeJournal;
  constructor(root:string,private readonly providerId:string,private readonly provider:Provider,private readonly assertAuthority:Authority,private readonly assertQuiescent:(record:PersistentEnvironmentRecord)=>void){this.journal=new ScopeJournal(root);}
  private permit(scope:EnvironmentScope,policy:LinuxPolicy){
    if(process.env.ZOESKOUL_LEARNING_PRIVATE_LIFECYCLE_ACK!=='OPERATOR_ONLY_NO_PUBLIC_ADMISSION')throw Error('PRIVATE_LIFECYCLE_DISABLED');
    privatePersistentProfile(policy,process.env);this.assertAuthority(scope,policy);
  }
  private plan(record:PersistentEnvironmentRecord,policy:LinuxPolicy,observed:PersistentEnvironmentEvidence['observed'],intent:'open'|'stop'|'idle-stop'|'reconcile'){
    this.permit(record.scope,policy);this.permit(record.scope,record.policy);
    const exact=record.resourceId!==null&&(observed==='running'||observed==='stopped');
    const evidence:PersistentEnvironmentEvidence={providerId:this.providerId,backend:'docker',scopeLeaseHeld:true,registryReadVerified:true,hardQuotaVerified:false,nonRootIsolationVerified:false,durableFilesystemVerified:false,observed,observedSpec:persistentEnvironmentSpec(record),...(exact?{identityVerified:true,observedResourceId:record.resourceId!}:{}),explicitStopAuthorized:intent==='stop',idleStopVerified:intent==='idle-stop'};
    const result=planPrivatePersistentDockerLifecycle(record.scope,policy,[record],evidence,intent);
    if(result.action==='blocked')throw Error(result.reason);return result;
  }
  private async observe(record:PersistentEnvironmentRecord){this.permit(record.scope,record.policy);const state=await this.provider.inspect(record);this.permit(record.scope,record.policy);return state;}
  async open(scope:EnvironmentScope,policy:LinuxPolicy):Promise<{action:'created'|'resumed';record:PersistentEnvironmentRecord}>{
    // Snapshot request values before any async work.
    const requested=freezeRecord({scope,policy,generation:randomUUID(),providerId:this.providerId,backend:'docker',state:'reserved',resourceId:null});
    this.permit(requested.scope,requested.policy);
    return this.journal.locked(requested.scope,async(read,write,activity)=>{
      let record=read();const created=!record;
      const commit=(next:PersistentEnvironmentRecord)=>{this.permit(next.scope,next.policy);const frozen=freezeRecord(next);write(frozen);record=frozen;return frozen;};
      if(!record){
        if(await this.observe(requested)!=='absent')throw Error('PRIVATE_SCOPE_NOT_ABSENT');
        const plan=planPrivatePersistentDockerLifecycle(requested.scope,requested.policy,[],{providerId:this.providerId,backend:'docker',scopeLeaseHeld:true,registryReadVerified:true,hardQuotaVerified:false,nonRootIsolationVerified:false,durableFilesystemVerified:false,observed:'scope_absent'},'open');
        if(plan.action!=='reserve')throw Error('PRIVATE_RESERVATION_DENIED');
        record=commit(requested);
      }
      if(record.providerId!==this.providerId||record.backend!=='docker'||!samePolicy(record.policy,requested.policy))throw Error('PRIVATE_POLICY_OR_PROVIDER_CHANGED');
      let observed=await this.observe(record);
      if(activity()?.terminalLeases.length && (record.state!=='running'||observed!=='running'))throw Error('PRIVATE_ACTIVE_TERMINAL_RECOVERY_REQUIRED');
      if(record.state==='reserved'){
        const plan=this.plan(record,requested.policy,observed==='absent'?'resource_absent':'unknown','open');
        if(plan.action!=='provision')throw Error('PRIVATE_PROVISION_DENIED');
        const allocating=commit({...record,state:plan.nextState});
        // The immutable ID must be committed BEFORE starting. If allocation is
        // ambiguous, retain the allocating record and never adopt by name.
        const id=await this.provider.create(allocating);
        record=commit({...allocating,resourceId:id});observed=await this.observe(record);
      }
      if((record.state==='allocating'||record.state==='stopping'||record.state==='running')&&observed==='stopped'){
        const plan=this.plan(record,requested.policy,observed,'reconcile');if(plan.action!=='commit')throw Error('PRIVATE_RECONCILE_DENIED');
        record=commit({...record,state:plan.nextState});
      }
      // Do not accept a crashed/failed start merely because PID 1 is running:
      // the standard provider's initial workspace readiness may not have run.
      if(record.state==='starting'||record.state==='recovery_required')throw Error('PRIVATE_START_RECOVERY_REQUIRED');
      const plan=this.plan(record,requested.policy,observed==='absent'?'resource_absent':observed,'open');
      if(plan.action==='reuse'){write(record,{lastActivityAt:Date.now(),terminalLeases:activity()?.terminalLeases??[]});return {action:'resumed',record};}
      if(plan.action!=='start')throw Error('PRIVATE_START_DENIED');
      const starting=commit({...record,state:plan.nextState});
      await this.provider.start(starting);
      if(await this.observe(starting)!=='running')throw Error('PRIVATE_START_UNVERIFIED');
      // Commit readiness and idle evidence together under the same lock.
      this.permit(starting.scope,starting.policy);
      record=freezeRecord({...starting,state:'running'});
      write(record,emptyActivity());
      return {action:created?'created':'resumed',record};
    });
  }
  /** Attach only through the same durable registry. A lost create/exit response
   * retains the lease; disconnect is transport-only and never releases it. */
  /** Trusted private browser composition: read exact durable activity under the
   * existing scope lock. No allocation, adoption, or release of unknown leases. */
  async browserActivity(scope:EnvironmentScope,policy:LinuxPolicy,expectedId:string){
    this.permit(scope,policy);
    return this.journal.locked(scope,async(read,_write,activity)=>{
      const record=read(),a=activity();
      if(!record||record.resourceId!==expectedId||record.providerId!==this.providerId||!samePolicy(record.policy,policy)||record.state!=='running'||!a)throw Error('PRIVATE_BROWSER_ACTIVITY_UNVERIFIED');
      this.permit(record.scope,record.policy);
      if(await this.observe(record)!=='running')throw Error('PRIVATE_BROWSER_ACTIVITY_UNVERIFIED');
      this.permit(record.scope,record.policy);
      return {record,terminalCount:a.terminalLeases.length};
    });
  }
  async attachTerminal(scope:EnvironmentScope,policy:LinuxPolicy,expectedId:string,program?:UnifiedPythonProgram):Promise<UnifiedLinuxTerminal>{
    const request=freezeRecord({scope,policy,generation:randomUUID(),providerId:this.providerId,backend:'docker',state:'reserved',resourceId:null});
    this.permit(request.scope,request.policy);
    const selected=program===undefined?undefined:Object.freeze({...program});
    return this.journal.locked(request.scope,async(read,write,activity)=>{
      const record=read();
      if(!record||record.resourceId!==expectedId||record.providerId!==this.providerId||record.backend!=='docker'||!samePolicy(record.policy,request.policy)||record.state!=='running')throw Error('PRIVATE_TERMINAL_IDENTITY_MISMATCH');
      const p=privatePersistentProfile(record.policy,process.env);
      if(p.mode==='administrator'&&selected!==undefined)throw Error('PERSISTENT_ADMIN_PROGRAM_UNAVAILABLE');
      if(!this.provider.terminal)throw Error('PRIVATE_TERMINAL_UNAVAILABLE');
      const a=activity();if(!a)throw Error('PRIVATE_ACTIVITY_UNVERIFIED');
      if(a.terminalLeases.length>=record.policy.limits.maxTerminals)throw Error('PRIVATE_TERMINAL_LIMIT');
      if(await this.observe(record)!=='running')throw Error('PRIVATE_TERMINAL_NOT_RUNNING');
      const lease=randomUUID();this.permit(record.scope,record.policy);
      write(record,{lastActivityAt:Date.now(),terminalLeases:[...a.terminalLeases,lease]});
      let live=true,release:Promise<boolean>|undefined;
      const authorized=()=>{try{if(!live)return false;this.permit(record.scope,record.policy);return true;}catch{return false;}};
      // An ambiguous launch retains the reservation. No direct provider attach
      // or external writer may bypass this registry during the private pilot.
      const terminal=await this.provider.terminal(record,authorized,selected);
      return Object.freeze({stream:terminal.stream,
        disconnect:()=>terminal.disconnect(),
        resize:async(rows:number,cols:number)=>{if(!authorized())throw Error('PRIVATE_TERMINAL_DENIED');await terminal.resize(rows,cols);},
        exited:async()=>{
          if(!live)return true;
          if(release)return release;
          release=(async()=>{
            // A transport close is not proof the Docker exec exited.
            this.permit(record.scope,record.policy);
            if(await terminal.exited()!==true)return false;
            return this.journal.locked(record.scope,async(r,w,act)=>{
              this.permit(record.scope,record.policy);
              const current=r(),currentActivity=act();
              if(!current||current.resourceId!==record.resourceId||current.generation!==record.generation||current.providerId!==record.providerId||!samePolicy(current.policy,record.policy)||current.state!=='running'||!currentActivity?.terminalLeases.includes(lease))throw Error('PRIVATE_TERMINAL_LEASE_UNVERIFIED');
              w(current,{lastActivityAt:Date.now(),terminalLeases:currentActivity.terminalLeases.filter(v=>v!==lease)});live=false;return true;
            });
          })();
          try{return await release;}finally{release=undefined;}
        },
      });
    });
  }
  async stop(scope:EnvironmentScope,policy:LinuxPolicy,expectedId:string):Promise<PersistentEnvironmentRecord>{
    const result=await this.stopInternal(scope,policy,expectedId,'stop');if(!result)throw Error('PRIVATE_STOP_DENIED');return result;
  }
  /** A trusted scheduler may call this for an exact owned environment. No
   * browser-selected time or activity evidence. Null means not yet eligible. */
  async idleStop(scope:EnvironmentScope,policy:LinuxPolicy,expectedId:string):Promise<PersistentEnvironmentRecord|null>{
    return this.stopInternal(scope,policy,expectedId,'idle-stop');
  }
  private async stopInternal(scope:EnvironmentScope,policy:LinuxPolicy,expectedId:string,intent:'stop'|'idle-stop'):Promise<PersistentEnvironmentRecord|null>{
    const request=freezeRecord({scope,policy,generation:randomUUID(),providerId:this.providerId,backend:'docker',state:'reserved',resourceId:null});
    this.permit(request.scope,request.policy);
    return this.journal.locked(request.scope,async(read,write,activity)=>{
      const record=read();if(!record||record.resourceId!==expectedId||record.providerId!==this.providerId||record.backend!=='docker'||!samePolicy(record.policy,request.policy))throw Error('PRIVATE_STOP_IDENTITY_MISMATCH');
      const a=activity();
      if(a?.terminalLeases.length){if(intent==='idle-stop')return null;throw Error('PRIVATE_ACTIVE_TERMINALS');}
      if(intent==='idle-stop'){
        const now=Date.now();if(!a||now<a.lastActivityAt||now-a.lastActivityAt<record.policy.limits.idleMinutes*60_000)return null;
      }
      this.assertQuiescent(record);const observed=await this.observe(record);
      const plan=this.plan(record,request.policy,observed==='absent'?'resource_absent':observed,intent);
      if(plan.action==='already_stopped')return record;
      if(plan.action!=='stop')throw Error('PRIVATE_STOP_DENIED');
      const stopping=freezeRecord({...record,state:plan.nextState});this.assertQuiescent(stopping);this.permit(stopping.scope,stopping.policy);write(stopping);
      this.assertQuiescent(stopping);await this.provider.stop(stopping);
      if(await this.observe(stopping)!=='stopped')throw Error('PRIVATE_STOP_UNVERIFIED');
      const stopped=freezeRecord({...stopping,state:'stopped'});write(stopped);return stopped;
    });
  }
}
