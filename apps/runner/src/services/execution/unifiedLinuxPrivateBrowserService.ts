import { randomUUID } from 'node:crypto';
import { environmentScopeKey, type EnvironmentScope, type PersistentEnvironmentRecord } from './unifiedLinuxAdmission.js';
import type { UnifiedAdmissionContext } from './unifiedLinuxAdmissionService.js';
import { UnifiedLinuxBrowserAdmission, type UnifiedBrowserService } from './unifiedLinuxBrowserAdmission.js';
import { createUnifiedBrowserHttpHandler, type PersistentBrowserResolver } from './unifiedLinuxBrowserApi.js';
import { resolvePrivateProfileSelection, type PersistentLinuxMode } from './unifiedLinuxPrivateProfileSelection.js';
import type { IncomingMessage } from 'node:http';
import type { EnvironmentResult, ManagedEnvironment, TerminalResult, UnifiedLinuxTerminal, UnifiedPythonProgram } from './unifiedLinuxEnvironmentManager.js';
import { UnifiedLinuxTerminalTransport } from './unifiedLinuxTerminalTransport.js';
import { resolveUnifiedLinuxPolicy, type LinuxPolicy } from './unifiedLinuxPolicy.js';
import { privatePersistentProfile } from './unifiedLinuxPrivatePersistentProfile.js';
import type { UnifiedLinuxPrivatePersistentLifecycle } from './unifiedLinuxPrivatePersistentLifecycle.js';

const denied=(reason:string)=>({ok:false as const,reason});
type Entry={record:PersistentEnvironmentRecord; view:ManagedEnvironment; slots:Map<string,UnifiedLinuxTerminal>; blocked?:boolean};
/** Private terminal-only browser composition. A trusted host must enforce
 * authenticated operator scope, current revocation, executor identity, legacy
 * exclusion, and fresh grant verification. No public registration or defaults.
 * A single instance exclusively owns browser PTYs for its durable journal. */
export class UnifiedLinuxPrivateBrowserService implements UnifiedBrowserService {
  readonly transport:UnifiedLinuxTerminalTransport;
  private readonly entries=new Map<string,Entry>();
  private tail:Promise<unknown>=Promise.resolve();
  constructor(private readonly lifecycle:UnifiedLinuxPrivatePersistentLifecycle,
    private readonly authority:(scope:EnvironmentScope,policy:LinuxPolicy)=>void,
    private readonly verifyOpen:(context:UnifiedAdmissionContext,grant:unknown)=>void){
    this.transport=new UnifiedLinuxTerminalTransport(this,4);
  }
  private serial<T>(fn:()=>Promise<T>):Promise<T>{const p=this.tail.catch(()=>undefined).then(fn);this.tail=p;return p;}
  private permit(scope:EnvironmentScope,policy:LinuxPolicy){
    if(process.env.ZOESKOUL_LEARNING_PRIVATE_BROWSER_PERSISTENT_ACK!=='OPERATOR_ONLY_TERMINAL_NO_PUBLIC_ADMISSION')throw Error('PRIVATE_BROWSER_DISABLED');
    privatePersistentProfile(policy,process.env);this.authority(scope,policy);
  }
  private allowed(e:Entry){try{this.permit(e.record.scope,e.record.policy);return true;}catch{return false;}}
  private entry(scope:EnvironmentScope,id:string){const e=this.entries.get(environmentScopeKey(scope));return e&&!e.blocked&&e.view.id===id&&this.allowed(e)?e:undefined;}
  get(scope:EnvironmentScope){return this.entries.get(environmentScopeKey(scope))?.view;}
  currentEnvironmentId(scope:EnvironmentScope){return this.get(scope)?.id;}
  open(context:UnifiedAdmissionContext,grant:unknown):Promise<EnvironmentResult>{
    const scope=Object.freeze({...context.scope});const resolution=resolveUnifiedLinuxPolicy(context.policy);
    if(!resolution.ok)return Promise.resolve(denied(resolution.reason));const policy=resolution.policy;
    return this.serial(async()=>{
      this.permit(scope,policy);this.verifyOpen(context,grant);
      const key=environmentScopeKey(scope),old=this.entries.get(key);
      if(!old&&this.entries.size>=2)return denied('UNIFIED_ENVIRONMENT_LIMIT');
      let opened:Awaited<ReturnType<UnifiedLinuxPrivatePersistentLifecycle['open']>>;
      try{opened=await this.lifecycle.open(scope,policy);}catch(error){if(old)old.blocked=true;throw error;}
      const record=opened.record;
      if(!record.resourceId)return denied('PRIVATE_BROWSER_RESOURCE_UNVERIFIED');
      let evidence:Awaited<ReturnType<UnifiedLinuxPrivatePersistentLifecycle['browserActivity']>>;
      try{evidence=await this.lifecycle.browserActivity(scope,policy,record.resourceId);}catch(error){if(old)old.blocked=true;throw error;}
      this.permit(scope,policy);
      const id='env_'+record.generation;
      // Unknown reservations after a crash must not be projected as free slots.
      if(evidence.terminalCount!==(old?.slots.size??0)||old&&(old.view.id!==id||old.record.resourceId!==record.resourceId)){if(old)old.blocked=true;return denied('PRIVATE_BROWSER_RECOVERY_REQUIRED');}
      const view:ManagedEnvironment=Object.freeze({id,scope:record.scope,policy:record.policy,state:'running',terminalCount:evidence.terminalCount,createdAt:old?.view.createdAt??Date.now()});
      this.entries.set(key,{record,view,slots:old?.slots??new Map()});
      return {ok:true,action:opened.action,environment:view};
    });
  }
  ownsTerminal(scope:EnvironmentScope,id:string,terminalId:string,terminal:UnifiedLinuxTerminal){
    const e=this.entry(scope,id);return !!e&&e.slots.get(terminalId)===terminal;
  }
  attachTerminal(scope:EnvironmentScope,id:string,program?:UnifiedPythonProgram):Promise<TerminalResult>{
    return this.serial(async()=>{
      const e=this.entry(scope,id);if(!e||!e.record.resourceId)return denied('UNIFIED_TERMINAL_FORBIDDEN');
      // No root-controlled Python helpers or workspace synchronization in this slice.
      if(program)return denied('PRIVATE_BROWSER_PROGRAM_UNAVAILABLE');
      if(e.slots.size>=e.record.policy.limits.maxTerminals)return denied('UNIFIED_TERMINAL_LIMIT');
      let terminal:UnifiedLinuxTerminal;
      try{terminal=await this.lifecycle.attachTerminal(e.record.scope,e.record.policy,e.record.resourceId);}catch{e.blocked=true;return denied('PRIVATE_BROWSER_TERMINAL_RECOVERY_REQUIRED');}
      const terminalId='term_'+randomUUID();e.slots.set(terminalId,terminal);e.view=Object.freeze({...e.view,terminalCount:e.slots.size});
      return {ok:true,terminalId,terminal};
    });
  }
  reapTerminal(scope:EnvironmentScope,id:string,terminalId:string):Promise<boolean>{
    return this.serial(async()=>{
      const e=this.entry(scope,id),terminal=e?.slots.get(terminalId);if(!e||!terminal)return false;
      if(await terminal.exited()!==true)return false;
      try{terminal.disconnect();}catch{/* verified exit */}
      e.slots.delete(terminalId);e.view=Object.freeze({...e.view,terminalCount:e.slots.size});return true;
    });
  }
  authorizeEnvironment(scope:EnvironmentScope,id:string){return !!this.entry(scope,id);}
  browserStatus(scope:EnvironmentScope,id:string){const e=this.entry(scope,id);if(!e)return undefined;return {environmentId:id,state:e.view.state,terminalCount:e.view.terminalCount,maxTerminals:e.record.policy.limits.maxTerminals,resetAllowed:false,terminals:this.transport.listScoped(scope,id),recentRuns:this.transport.completedRunsScoped(scope,id)};}
  openTerminal(scope:EnvironmentScope,id:string,program?:UnifiedPythonProgram){if(program)return Promise.resolve(denied('PRIVATE_BROWSER_PROGRAM_UNAVAILABLE'));return this.transport.openTerminal(scope,id,()=>this.authorizeEnvironment(scope,id));}
  requestShellExit(scope:EnvironmentScope,id:string,terminalId:string){return Promise.resolve(this.transport.requestShellExitScoped(scope,id,terminalId));}
  authorizeAttach(scope:EnvironmentScope,id:string,terminalId:string){return this.authorizeEnvironment(scope,id)&&this.transport.canConnectScoped(terminalId,scope,id);}
  authorizeTerminalSession(scope:EnvironmentScope,id:string,terminalId:string){return this.authorizeEnvironment(scope,id)&&this.transport.ownsLiveTerminalScoped(terminalId,scope,id);}
  // The old end/reset contract is destructive. Never translate it to deletion
  // or claim absence. Persistent stop and reset are separate future operations.
  end(_scope:EnvironmentScope,_id:string,_confirmed:boolean,_intent?:'end'|'reset'):Promise<EnvironmentResult>{return Promise.resolve(denied('PRIVATE_BROWSER_END_UNAVAILABLE'));}
}

/** Explicit composition for the existing isolated local pilot host. No listener
 * or Docker work starts here. authorizeRequest validates the bridge secret,
 * origin, actor and fresh request grant; authorizeProfile resolves trusted
 * policy for the authenticated base scope; authority rechecks revocation and
 * exact derived ownership synchronously throughout an attached PTY. */
export function createPrivatePersistentBrowserComposition(deps:{
  lifecycle:UnifiedLinuxPrivatePersistentLifecycle;
  authority:(scope:EnvironmentScope,policy:LinuxPolicy)=>void;
  verifyOpen:(context:UnifiedAdmissionContext,grant:unknown)=>void;
  authorizeRequest:(request:IncomingMessage,action:string)=>Promise<{base:EnvironmentScope;grant?:unknown}|null>;
  authorizeProfile:(base:EnvironmentScope,profile:PersistentLinuxMode)=>LinuxPolicy;
}){
  const origin='http://localhost:3000';
  const service=new UnifiedLinuxPrivateBrowserService(deps.lifecycle,deps.authority,deps.verifyOpen);
  const browser=new UnifiedLinuxBrowserAdmission(service,origin);
  const resolver:PersistentBrowserResolver=async(req,action,profile)=>{
    const authorized=await deps.authorizeRequest(req,action);if(!authorized)return null;
    const selected=resolvePrivateProfileSelection(authorized.base,profile,deps.authorizeProfile);
    deps.authority(selected.scope,selected.policy);
    const p=selected.policy;
    return {context:{scope:selected.scope,policy:{platform:p,organization:p,course:p,entitlement:p,verifiedRuntime:p,requested:p}},grant:authorized.grant};
  };
  const httpHandler=createUnifiedBrowserHttpHandler(browser,origin,async()=>null,undefined,resolver);
  return Object.freeze({httpHandler,attachGate:browser,transport:service.transport,service});
}
