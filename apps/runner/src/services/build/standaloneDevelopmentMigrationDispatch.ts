import {requestStandaloneDevelopmentMigrationAuthority} from "./tanstackSavedSourceAuthorityClient.js";
import type {ProductionBuildJobRequestV1} from "@zoeskoul/build-executor-contracts";
import {workerVerificationSnapshot} from "./tanstackWorkerRuntimePolicy.js";
import {authorizeTanstackBuildDependencies} from "./tanstackPreviewSourceAuthorization.js";
import {expectedCandidateMigrationHistory} from "./standaloneVerificationMigrationDispatch.js";
import {parseStandaloneVerificationMigrationGrant} from "./standaloneVerificationMigrationBinding.js";
import {drainTanstackDevelopmentMigrationPreviews} from "./tanstackPreviewProjectDrain.js";
import {sharedPreviewProjectDrains} from "./sharedPreviewRuntimeState.js";
import {openStandaloneDatabaseSandbox,isStandaloneDevelopmentMigrationExecutionScope,standaloneDevelopmentMigrationAllowed,type StandaloneDevelopmentMigrationExecutionScope} from "./standaloneDatabaseSandbox.js";
import {executeTanstackWorkerDevelopmentMigration} from "./tanstackWorkerBuild.js";
import {withZoeBuildBuildSlot} from "./zoeBuildBuildCapacity.js";
import type {DevelopmentMigrationIdentity} from "./previewProjectDrainPolicy.js";
const need=(ok:unknown)=>{if(!ok)throw Error("APP_DATABASE_DEVELOPMENT_MIGRATION_DISPATCH_DENIED");};
const ack=(v:unknown)=>!!v&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).length===1&&(v as {ok?:unknown}).ok===true;
export type DevelopmentMigrationWorkerAuthority=Readonly<{
 /** Verify exact signed authority before acquiring a project drain. */
 preflight(scope:DevelopmentMigrationIdentity):Promise<unknown>;
 /** Admit the durable journal, checking saved baseline and absence of DB sessions. */
 admit(scope:DevelopmentMigrationIdentity,history:ReturnType<typeof expectedCandidateMigrationHistory>):Promise<unknown>;
 /** Claim once and return the exact migration role grant only after rechecking sessions. */
 resolve(scope:DevelopmentMigrationIdentity):Promise<unknown>;
 authorize(scope:DevelopmentMigrationIdentity,bindingFingerprint:string):Promise<unknown>;
 /** Verify the durable journal and reconcile exact history/ACL after worker cleanup. */
 complete(scope:DevelopmentMigrationIdentity):Promise<unknown>;
 trustedApply?(scope:DevelopmentMigrationIdentity,files:readonly {path:string;content:string}[]):Promise<unknown>;
}>;
type RunnerScope=Readonly<{workspaceRoot:string;filesystemPolicy:string;sandboxUser:string}>;
/** Internal adapter only. The authenticated composition below binds the exact
 * persistent allocation; no public HTTP dispatch or retry is introduced. */
export async function dispatchStandaloneDevelopmentMigration(request:ProductionBuildJobRequestV1,input:DevelopmentMigrationIdentity,runner:RunnerScope,authority:DevelopmentMigrationWorkerAuthority){
 request=structuredClone(request);runner=Object.freeze({...runner});
 const identity=Object.freeze({ownerKey:input.ownerKey,projectId:input.projectId,sourceVersion:input.sourceVersion,attemptId:input.attemptId,snapshotSha256:input.snapshotSha256});
 const enabled=()=>standaloneDevelopmentMigrationAllowed(identity);
 need(enabled()&&/^u:[a-f0-9]{64}$/.test(identity.ownerKey)&&identity.projectId===request.buildProjectId&&identity.sourceVersion===request.sourceVersion&&identity.snapshotSha256===workerVerificationSnapshot(request)&&request.browserChecks===undefined&&runner.filesystemPolicy==="shared-group-v1"&&runner.sandboxUser==="1000:0");
 authorizeTanstackBuildDependencies(request);
 const history=expectedCandidateMigrationHistory(request);
 return withZoeBuildBuildSlot(async()=>{
  need(enabled());const admission=await authority.preflight(identity);
  const trusted=!!admission&&typeof admission==="object"&&!Array.isArray(admission)&&Object.keys(admission).length===2&&(admission as {ok?:unknown;mode?:unknown}).ok===true&&(admission as {mode?:unknown}).mode==="trusted-additive";
  need((trusted&&!!authority.trustedApply||ack(admission))&&enabled());
  const drain=await drainTanstackDevelopmentMigrationPreviews(identity);
  const scope:StandaloneDevelopmentMigrationExecutionScope=Object.freeze({...drain,environment:"development"});
  need(enabled()&&ack(await authority.admit(identity,history))&&enabled());
  sharedPreviewProjectDrains.claimMigrationExecution(scope);
  let claimed=false;
  const held=()=>enabled()&&isStandaloneDevelopmentMigrationExecutionScope(scope);
  if(trusted){
   // The signed authority performs SQL and completes the durable journal. No generated tool receives a persistent DB credential.
   need(held()&&ack(await authority.trustedApply!(identity,request.files.filter(f=>/^prisma\/migrations\/[^/]+\/migration\.sql$/.test(f.path))))&&held());
   need(sharedPreviewProjectDrains.releaseCompletedMigrationDrain(scope));
   return Object.freeze({state:"development-migration-history-verified" as const,projectId:identity.projectId,sourceVersion:identity.sourceVersion,attemptId:identity.attemptId,snapshotSha256:identity.snapshotSha256});
  }
  const receipt=await executeTanstackWorkerDevelopmentMigration(request,identity.ownerKey,{scope,openMigrationBinding:async candidate=>{
   need(!claimed&&held()&&candidate.environment===scope.environment&&candidate.ownerKey===scope.ownerKey&&candidate.projectId===scope.projectId&&candidate.sourceVersion===scope.sourceVersion&&candidate.attemptId===scope.attemptId&&candidate.snapshotSha256===scope.snapshotSha256&&candidate.drainId===scope.drainId);
   claimed=true;
   const grant=parseStandaloneVerificationMigrationGrant(await authority.resolve(identity));
   const authorize=async()=>{try{return held()&&Date.now()<grant.expiresAtMs&&ack(await authority.authorize(identity,grant.bindingFingerprint))&&Date.now()<grant.expiresAtMs&&held();}catch{return false;}};
   need(await authorize());const leaseMs=Math.min(15*60_000,grant.expiresAtMs-Date.now());need(leaseMs>0);
   return openStandaloneDatabaseSandbox({workspaceRoot:runner.workspaceRoot,pool:"zoebuild",filesystemPolicy:runner.filesystemPolicy,sandboxUser:runner.sandboxUser,scope,target:{host:"127.0.0.1",port:grant.port,caPem:grant.caPem,database:grant.database,username:grant.username,purpose:"migration",transport:"private-unix"},password:grant.password,leaseMs,authorize});
  }});
  need(claimed&&held()&&receipt.state==="migration-complete"&&receipt.projectId===identity.projectId&&receipt.sourceVersion===identity.sourceVersion&&receipt.attemptId===identity.attemptId&&receipt.snapshotSha256===identity.snapshotSha256);
  // Never release on an ambiguous completion. The durable succeeded but
  // unpromoted journal also fences runtime admission after successful release.
  need(ack(await authority.complete(identity))&&held());
  need(sharedPreviewProjectDrains.releaseCompletedMigrationDrain(scope));
  return Object.freeze({...receipt,state:"development-migration-history-verified" as const});
 });
}

/** Trusted internal composition for a future authenticated HTTP caller. The
 * server-issued ticket is opaque to Runner and never reaches source, logs,
 * application env or the generic production-build request. */
export function makeDevelopmentMigrationWorkerAuthority(identityInput:DevelopmentMigrationIdentity,ticket:string,request= requestStandaloneDevelopmentMigrationAuthority):DevelopmentMigrationWorkerAuthority{
 const identity=Object.freeze({...identityInput});
 need(typeof ticket==="string"&&ticket.length<=256*1024&&/^[A-Za-z0-9_-]+\.[a-f0-9]{64}$/.test(ticket));
 const base={projectId:identity.projectId,sourceVersion:identity.sourceVersion,attemptId:identity.attemptId,snapshotSha256:identity.snapshotSha256,ticket};
 const exact=(scope:DevelopmentMigrationIdentity)=>need(scope.ownerKey===identity.ownerKey&&scope.projectId===identity.projectId&&scope.sourceVersion===identity.sourceVersion&&scope.attemptId===identity.attemptId&&scope.snapshotSha256===identity.snapshotSha256&&standaloneDevelopmentMigrationAllowed(identity));
 return {
  preflight:async scope=>{exact(scope);return request(identity.ownerKey,{...base,action:"preflight"});},
  admit:async(scope,history)=>{exact(scope);return request(identity.ownerKey,{...base,action:"admit",history});},
  resolve:async scope=>{exact(scope);return request(identity.ownerKey,{...base,action:"resolve"});},
  authorize:async(scope,bindingFingerprint)=>{exact(scope);return request(identity.ownerKey,{...base,action:"authorize",bindingFingerprint});},
  complete:async scope=>{exact(scope);return request(identity.ownerKey,{...base,action:"complete"});},
  trustedApply:async(scope,files)=>{exact(scope);return request(identity.ownerKey,{...base,action:"trusted-apply",files});},
 };
}
export function dispatchAuthenticatedStandaloneDevelopmentMigration(request:ProductionBuildJobRequestV1,identity:DevelopmentMigrationIdentity,runner:RunnerScope,ticket:string){
 return dispatchStandaloneDevelopmentMigration(request,identity,runner,makeDevelopmentMigrationWorkerAuthority(identity,ticket));
}
