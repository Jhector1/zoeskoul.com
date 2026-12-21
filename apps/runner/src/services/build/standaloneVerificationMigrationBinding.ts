import {PublicationRuntimeAuthorityTimeout} from "./publicationRuntimeAuthorityBudget.js";
import {parseStandaloneRuntimeChecks} from "@zoeskoul/build-executor-contracts";
import {createHash} from "node:crypto";
import {parseBrowserFunctionalChecks} from "@zoeskoul/build-executor-contracts";
import { requestStandaloneDatabaseVerificationAuthority } from "./tanstackSavedSourceAuthorityClient.js";
import { openStandaloneDatabaseSandbox, isStandaloneVerificationExecutionScope, type StandaloneVerificationExecutionScope } from "./standaloneDatabaseSandbox.js";
import { workerVerificationSnapshot } from "./tanstackWorkerRuntimePolicy.js";
import { executeTanstackWorkerVerificationMigration, executeTanstackWorkerVerificationRuntime,executeTanstackWorkerPublicationRuntime,executeTanstackWorkerBrowserDebug } from "./tanstackWorkerBuild.js";
import type {StandalonePrivateApiCheck} from "./standalonePrivateApiChecks.js";
import type { ProductionBuildJobRequestV1 } from "@zoeskoul/build-executor-contracts";

function check(ok:unknown):asserts ok {if(!ok)throw Error("APP_DATABASE_VERIFICATION_AUTHORITY_DENIED");}
export function standaloneVerificationMigrationAllowed(scope:StandaloneVerificationExecutionScope,env:Readonly<Record<string,string|undefined>>=process.env){
 return env.RUNNER_EXECUTION_POOL==="zoebuild"&&isStandaloneVerificationExecutionScope(scope)&&/^u:[a-f0-9]{64}$/.test(scope.ownerKey)&&/^[A-Za-z0-9_-]{4,128}$/.test(scope.projectId)&&Number.isSafeInteger(scope.sourceVersion)&&scope.sourceVersion>=0;
}
/** Authenticated compiler-only service admission. This structural check
 * does not grant database credentials. The worker independently verifies the
 * signed dependency approval and exact request snapshot before execution. */
export function standaloneVerificationCompilerAdmitted(scope:StandaloneVerificationExecutionScope,env:Readonly<Record<string,string|undefined>>){
 return standaloneVerificationMigrationAllowed(scope,env);
}
function parseVerificationGrant(value:unknown,purpose:"migration"|"runtime"){
 const suffix=purpose==="runtime"?"_r":"_m";
 check(value&&typeof value==="object"&&!Array.isArray(value));const v=value as Record<string,unknown>;
 check(Object.keys(v).length===8&&v.ok===true&&typeof v.bindingFingerprint==="string"&&/^[a-f0-9]{64}$/.test(v.bindingFingerprint)&&typeof v.database==="string"&&/^zb_[a-f0-9]{40}$/.test(v.database)&&v.username===v.database+suffix&&typeof v.password==="string"&&/^[a-f0-9]{64}$/.test(v.password)&&typeof v.port==="number"&&Number.isInteger(v.port)&&v.port>0&&v.port<=65535&&typeof v.caPem==="string"&&v.caPem.includes("-----BEGIN CERTIFICATE-----")&&v.caPem.length<=128*1024&&typeof v.expiresAtMs==="number"&&Number.isSafeInteger(v.expiresAtMs)&&v.expiresAtMs>Date.now());
 return {bindingFingerprint:v.bindingFingerprint,database:v.database,username:v.database+suffix,password:v.password,port:v.port,caPem:v.caPem,expiresAtMs:v.expiresAtMs};
}
export function parseStandaloneVerificationMigrationGrant(value:unknown){return parseVerificationGrant(value,"migration");}
export function parseStandaloneVerificationRuntimeGrant(value:unknown){return parseVerificationGrant(value,"runtime");}
export function standaloneVerificationRuntimeAllowed(scope:StandaloneVerificationExecutionScope,env:Readonly<Record<string,string|undefined>>=process.env){
 return standaloneVerificationMigrationAllowed(scope,env);
}
type RunnerScope=Readonly<{workspaceRoot:string;filesystemPolicy:string;sandboxUser:string}>;
type Dependencies=Readonly<{env?:Readonly<Record<string,string|undefined>>;request?:typeof requestStandaloneDatabaseVerificationAuthority;open?:typeof openStandaloneDatabaseSandbox}>;
function makeVerificationBinding(scopeInput:StandaloneVerificationExecutionScope,runnerInput:RunnerScope,purpose:"migration"|"runtime",deps:Dependencies={},browserSha256?:string,debug=false,onDebugGrant?:(values:readonly string[])=>void,publicationRuntime=false) {
 const scope=Object.freeze({...scopeInput}),runner=Object.freeze({...runnerInput}),env=deps.env??process.env;
 const enabled=()=>purpose==="runtime"?standaloneVerificationRuntimeAllowed(scope,env):standaloneVerificationMigrationAllowed(scope,env);
 check((purpose==="migration"||typeof browserSha256==="string"&&/^[a-f0-9]{64}$/.test(browserSha256))&&enabled()&&runner.filesystemPolicy==="shared-group-v1"&&runner.sandboxUser==="1000:0");
 check(!publicationRuntime||(purpose==="runtime"&&!debug&&scope.sourceVersion>0));
 const request=deps.request??requestStandaloneDatabaseVerificationAuthority,open=deps.open??openStandaloneDatabaseSandbox;
 let claimed=false;
 return async(candidate:StandaloneVerificationExecutionScope)=>{
  check(!claimed&&enabled()&&candidate.environment==="verification"&&candidate.ownerKey===scope.ownerKey&&candidate.projectId===scope.projectId&&candidate.sourceVersion===scope.sourceVersion&&candidate.attemptId===scope.attemptId&&candidate.snapshotSha256===scope.snapshotSha256);
  claimed=true;
  const authorityScope={projectId:scope.projectId,sourceVersion:scope.sourceVersion,attemptId:scope.attemptId,snapshotSha256:scope.snapshotSha256};
  const resolution=purpose==="runtime"?{...authorityScope,action:debug?"runtime-debug-resolve" as const:"runtime-resolve" as const,browserSha256:browserSha256!}:{...authorityScope,action:"resolve" as const};
  const grant=parseVerificationGrant(publicationRuntime?await request(scope.ownerKey,resolution,{publicationRuntime:true}):await request(scope.ownerKey,resolution),purpose);
  let initialAuthorizationTimedOut=false;
  if(debug)onDebugGrant?.([grant.password,grant.username,grant.database,grant.bindingFingerprint]);
  const authorize=async()=>{
   try{
    if(!enabled()||Date.now()>=grant.expiresAtMs)return false;
    const poll={...authorityScope,action:purpose==="runtime"?(debug?"runtime-debug-authorize" as const:"runtime-authorize" as const):"authorize" as const,bindingFingerprint:grant.bindingFingerprint};
    const result=publicationRuntime?await request(scope.ownerKey,poll,{publicationRuntime:true}):await request(scope.ownerKey,poll);
    return Date.now()<grant.expiresAtMs&&!!result&&typeof result==="object"&&!Array.isArray(result)&&Object.keys(result).length===1&&(result as {ok?:unknown}).ok===true;
   }catch(error){if(publicationRuntime&&error instanceof PublicationRuntimeAuthorityTimeout){initialAuthorizationTimedOut=true;throw error;}return false;}
  };
  const leaseMs=Math.min(15*60_000,grant.expiresAtMs-Date.now());check(leaseMs>0);
  try{return await open({workspaceRoot:runner.workspaceRoot,pool:"zoebuild",filesystemPolicy:runner.filesystemPolicy,sandboxUser:runner.sandboxUser,scope,target:{host:"127.0.0.1",port:grant.port,caPem:grant.caPem,database:grant.database,username:grant.username,purpose,transport:"private-unix"},password:grant.password,leaseMs,authorize,...(publicationRuntime?{publicationRuntime:true as const}:{})});}catch(error){if(publicationRuntime&&initialAuthorizationTimedOut)throw new PublicationRuntimeAuthorityTimeout();throw error;}
 };
}
export function makeStandaloneVerificationMigrationBinding(scope:StandaloneVerificationExecutionScope,runner:RunnerScope,deps:Dependencies={}){return makeVerificationBinding(scope,runner,"migration",deps);}
export function makeStandaloneVerificationRuntimeBinding(scope:StandaloneVerificationExecutionScope,runner:RunnerScope,browserSha256:string,deps:Dependencies={}){return makeVerificationBinding(scope,runner,"runtime",deps,browserSha256);}
/** Internal entry point for an admitted build slot and durable attempt claim.
 * No HTTP dispatch or attempt allocation is introduced here. The next caller
 * must own both, so repeating a generic production-build cannot run DDL. */
export function makeStandalonePublicationRuntimeBinding(scope:StandaloneVerificationExecutionScope,runner:RunnerScope,browserSha256:string,deps:Dependencies={}){
 return makeVerificationBinding(scope,runner,"runtime",deps,browserSha256,false,undefined,true);
}
export async function executeScopedStandaloneVerificationMigration(request:ProductionBuildJobRequestV1,scope:StandaloneVerificationExecutionScope,runner:RunnerScope){
 check(standaloneVerificationMigrationAllowed(scope)&&scope.projectId===request.buildProjectId&&scope.sourceVersion===request.sourceVersion&&scope.snapshotSha256===workerVerificationSnapshot(request));
 return executeTanstackWorkerVerificationMigration(request,scope.ownerKey,{scope,openMigrationBinding:makeStandaloneVerificationMigrationBinding(scope,runner)});
}

/** Internal runtime-only verification; caller must own the canonical build slot.
 * The ordinary build HTTP route cannot select this lane. */
export async function executeScopedStandaloneVerificationRuntime(request:ProductionBuildJobRequestV1,scope:StandaloneVerificationExecutionScope,runner:RunnerScope,apiChecks?:readonly StandalonePrivateApiCheck[],reportProgress?:(stage:string,browserStep?:import("@zoeskoul/build-executor-contracts").BrowserProgressStep)=>void){
 check(standaloneVerificationRuntimeAllowed(scope)&&scope.projectId===request.buildProjectId&&scope.sourceVersion===request.sourceVersion&&scope.snapshotSha256===workerVerificationSnapshot(request)&&!!request.browserChecks?.length);
 check(apiChecks===undefined);
 const {checks:browser}=parseStandaloneRuntimeChecks(request.browserChecks);
 const browserSha256=createHash("sha256").update(JSON.stringify(browser),"utf8").digest("hex");
 return executeTanstackWorkerVerificationRuntime({...request,browserChecks:browser},scope.ownerKey,{scope,openRuntimeBinding:makeStandaloneVerificationRuntimeBinding(scope,runner,browserSha256)},reportProgress);
}

export async function executeScopedStandalonePublicationRuntime(request:ProductionBuildJobRequestV1,scope:StandaloneVerificationExecutionScope,runner:RunnerScope,reportProgress?:(stage:string,browserStep?:import("@zoeskoul/build-executor-contracts").BrowserProgressStep)=>void){
 check(standaloneVerificationRuntimeAllowed(scope)&&scope.projectId===request.buildProjectId&&scope.sourceVersion===request.sourceVersion&&scope.sourceVersion>0&&scope.snapshotSha256===workerVerificationSnapshot(request));
 const {checks:browser,renderSmoke}=parseStandaloneRuntimeChecks(request.browserChecks);
 check(renderSmoke);
 const browserSha256=createHash("sha256").update(JSON.stringify(browser),"utf8").digest("hex");
 return executeTanstackWorkerPublicationRuntime({...request,browserChecks:browser},scope.ownerKey,{scope,openRuntimeBinding:makeStandalonePublicationRuntimeBinding(scope,runner,browserSha256)},reportProgress);
}

export async function executeScopedStandaloneBrowserDebug(request:ProductionBuildJobRequestV1,scope:StandaloneVerificationExecutionScope,runner:RunnerScope,nextCommand:(observation:import("@zoeskoul/build-executor-contracts").BrowserDebugObservation)=>Promise<import("@zoeskoul/build-executor-contracts").BrowserDebugCommand>){
 check(standaloneVerificationRuntimeAllowed(scope)&&scope.projectId===request.buildProjectId&&scope.sourceVersion===request.sourceVersion&&scope.snapshotSha256===workerVerificationSnapshot(request));
 const browser=parseBrowserFunctionalChecks(request.browserChecks);
 check(browser.some(step=>step.op==="click"));
 const browserSha256=createHash("sha256").update(JSON.stringify(browser),"utf8").digest("hex");
 let secrets:readonly string[]=[];
 const redact=(value:string)=>secrets.reduce((text,secret)=>text.split(secret).join("[redacted]"),value)
   .replace(/postgres(?:ql)?:\/\/[^\s"'<>]+/gi,"[redacted database URL]")
   .replace(/\b[a-f0-9]{64}\b/gi,"[redacted token]");
 return executeTanstackWorkerBrowserDebug({...request,browserChecks:browser},scope.ownerKey,{scope,openRuntimeBinding:makeVerificationBinding(scope,runner,"runtime",{},browserSha256,true,values=>{secrets=values;}),debugNext:observation=>{
   check(secrets.length>0);
   // Browser text is untrusted; remove known database credentials before any
   // observation crosses the Runner boundary. No screenshot pixels leave here.
   return nextCommand({...observation,text:redact(observation.text).slice(0,3200),accessibility:redact(observation.accessibility).slice(0,1600),jpeg:null});
 }});
}
