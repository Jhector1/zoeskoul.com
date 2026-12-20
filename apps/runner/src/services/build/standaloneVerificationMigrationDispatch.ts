import { createHash } from "node:crypto";
import type { ProductionBuildJobRequestV1 } from "@zoeskoul/build-executor-contracts";
import { requestStandaloneDatabaseVerificationAuthority } from "./tanstackSavedSourceAuthorityClient.js";
import { executeScopedStandaloneVerificationMigration, standaloneVerificationMigrationAllowed } from "./standaloneVerificationMigrationBinding.js";
import { workerVerificationSnapshot } from "./tanstackWorkerRuntimePolicy.js";
import { authorizeTanstackBuildDependencies } from "./tanstackPreviewSourceAuthorization.js";
import type { StandaloneVerificationExecutionScope } from "./standaloneDatabaseSandbox.js";
const need=(ok:unknown)=>{if(!ok)throw Error("APP_DATABASE_VERIFICATION_DISPATCH_DENIED");};
const acknowledged=(x:unknown)=>!!x&&typeof x==="object"&&!Array.isArray(x)&&Object.keys(x).length===1&&(x as {ok?:unknown}).ok===true;
export function expectedCandidateMigrationHistory(request:ProductionBuildJobRequestV1){
 const history:{name:string;checksum:string}[]=[],seen=new Set<string>();
 for(const file of request.files){
  if(!file.path.startsWith("prisma/migrations/")||!file.path.endsWith("/migration.sql"))continue;
  const match=/^prisma\/migrations\/([A-Za-z0-9_-]{1,255})\/migration\.sql$/.exec(file.path);
  if(!match||seen.has(match[1]!))throw Error("APP_DATABASE_MIGRATION_HISTORY_INVALID");
  seen.add(match[1]!);history.push({name:match[1]!,checksum:createHash("sha256").update(file.content,"utf8").digest("hex")});
 }
 need(history.length>0);return history.sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
}
type RunnerScope=Parameters<typeof executeScopedStandaloneVerificationMigration>[2];
type Dependencies=Readonly<{request?:typeof requestStandaloneDatabaseVerificationAuthority;execute?:typeof executeScopedStandaloneVerificationMigration;authorize?:typeof authorizeTanstackBuildDependencies;env?:Readonly<Record<string,string|undefined>>}>;
/** Caller already holds canonical build slot. Separate explicit operation;
 * failed or lost requests retain the attempt, never automatically retry DDL. */
export async function dispatchScopedVerificationMigration(request:ProductionBuildJobRequestV1,scope:StandaloneVerificationExecutionScope,runner:RunnerScope,deps:Dependencies={}){
 const env=deps.env??process.env,authority=deps.request??requestStandaloneDatabaseVerificationAuthority,execute=deps.execute??executeScopedStandaloneVerificationMigration;
 need(standaloneVerificationMigrationAllowed(scope,env)&&scope.projectId===request.buildProjectId&&scope.sourceVersion===request.sourceVersion&&scope.snapshotSha256===workerVerificationSnapshot(request)&&request.browserChecks===undefined&&runner.filesystemPolicy==="shared-group-v1"&&runner.sandboxUser==="1000:0");
 (deps.authorize??authorizeTanstackBuildDependencies)(request);
 const history=expectedCandidateMigrationHistory(request),identity={projectId:scope.projectId,sourceVersion:scope.sourceVersion,attemptId:scope.attemptId,snapshotSha256:scope.snapshotSha256};
 need(acknowledged(await authority(scope.ownerKey,{...identity,action:"admit",history})));
 const receipt=await execute(request,scope,runner);
 need(receipt.state==="migration-complete"&&receipt.projectId===scope.projectId&&receipt.sourceVersion===scope.sourceVersion&&receipt.attemptId===scope.attemptId&&receipt.snapshotSha256===scope.snapshotSha256);
 // The sandbox has returned its exact receipt and cleaned up. The authority
 // still has to prove history and preserved records; no second DDL dispatch.
 const started=performance.now();
 let completed=false;
 try{
  completed=acknowledged(await authority(scope.ownerKey,{...identity,action:"complete"}));
 }catch{/* Missing acknowledgement is deliberately not migration success. */}
 finally{
  console.info("[ZOE-DB-MIGRATION-COMPLETION] "+JSON.stringify({projectId:scope.projectId,attemptId:scope.attemptId,stage:"runner-ack",outcome:completed?"completed":"unconfirmed",elapsedMs:Math.round(performance.now()-started)}));
 }
 if(!completed)throw Error("APP_DATABASE_MIGRATION_COMPLETION_UNCONFIRMED");
 return Object.freeze({...receipt,state:"migration-history-verified" as const});
}
