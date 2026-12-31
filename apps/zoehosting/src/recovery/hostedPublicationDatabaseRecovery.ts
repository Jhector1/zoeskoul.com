import {databaseAuthority} from "../authority/admission";
import "server-only";
import {isDeepStrictEqual} from "node:util";
import {deriveAppDatabaseNames,fenceIndependentVerificationDatabase,type Prisma,type PrismaClient} from "@zoeskoul/db";
import {acquireZoeGenerationOwnership} from "@zoeskoul/db/zoe-generation-ownership";
import {configuredStandaloneDatabaseAdmin,retireVerificationAllocation,verifyStandaloneDatabaseAdmission,type VerificationDatabaseScope} from "@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator";
import {confirmRunnerQuiescent} from "../../../zoebuild/src/lib/build/standaloneSyntheticBrowserDebug";
import {parseExistingDataCopyPlan} from "../../../zoebuild/src/lib/build/standaloneExistingDataVerification";
import {publicationDatabaseBindingSha256} from "../runtime/hostedPublicationDatabasePlan";
import {createStandaloneRenderSmokePlan} from "../../../zoebuild/src/lib/build/standaloneDraftVerificationPlan";
import {assertVerificationAllocationQuiescent,runtimeVerificationPlan} from "../../../zoebuild/src/lib/build/standaloneVerificationRuntimeJournal";
import {parseExpectedMigrationHistory,verificationMigrationBindingFingerprint,verificationRuntimeBindingFingerprint} from "../../../zoebuild/src/lib/build/standaloneVerificationMigrationJournal";

const PROVIDER="zoebuild-independent-postgres-v1";
const SHA=/^[a-f0-9]{64}$/;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const CANCELED="APP_DATABASE_PUBLICATION_ALLOCATION_FENCED";
function need(ok:unknown):asserts ok{if(!ok)throw Error("APP_DATABASE_PUBLICATION_RECONCILIATION_REQUIRED");}
type CommandFence=Readonly<{seal():Promise<boolean>;authorized():Promise<boolean>;terminalAlreadyFailed?:true}>;
/** Only the publication supervisor calls this. A true result means a retained
 * allocation was found (including blocked cleanup), not a successful build.
 * Before expiry, only an already-terminal command with exact authorization
 * can retire its isolated allocation. Missing, provisioning and partially deleted allocations are never recreated
 * or force-removed. No artifact or migration success is fabricated. */
export async function reconcileExpiredHostedPublicationDatabase(client:PrismaClient,scope:VerificationDatabaseScope,expectedGeneration:string,command:CommandFence):Promise<boolean>{
 const where={buildProjectId:scope.projectId,provider:PROVIDER,type:"database" as const,status:{not:"deleted" as const},config:{path:["publicationOperationId"],equals:scope.attemptId}};
 const list=()=>client.buildResource.findMany({where,take:2});
 const first=await list();if(!first.length)return false;
 try{
  need(first.length===1&&UUID.test(scope.attemptId)&&SHA.test(scope.snapshotSha256)&&scope.sourceVersion>0&&Number.isSafeInteger(scope.sourceVersion)&&/^(0|[1-9][0-9]{0,18})$/.test(expectedGeneration));
  const allocation=first[0]!,c=allocation.config;
  need(allocation.buildProjectId===scope.projectId&&allocation.provider===PROVIDER&&allocation.type==="database"&&allocation.status==="ready"&&c&&typeof c==="object"&&!Array.isArray(c)&&c.schemaVersion===1&&c.environment==="verification"&&c.ownerId===scope.ownerId&&c.sourceVersion===scope.sourceVersion&&c.attemptId===scope.attemptId&&c.publicationOperationId===scope.attemptId&&c.snapshotSha256===scope.snapshotSha256&&!("syntheticBrowserDebug" in c)&&typeof c.expiresAtMs==="number"&&Number.isSafeInteger(c.expiresAtMs)&&c.expiresAtMs>0&&(c.expiresAtMs<=Date.now()||command.terminalAlreadyFailed===true));
  const allocationId=allocation.providerRef,secretRef=allocation.secretRef,migrationSecretRef=c.migrationSecretRef,clusterSystemId=c.clusterSystemId,expiresAtMs=c.expiresAtMs;
  need(typeof allocationId==="string"&&/^[a-f0-9]{32}$/.test(allocationId)&&c.allocationId===allocationId&&typeof clusterSystemId==="string"&&typeof secretRef==="string"&&secretRef.startsWith("zoebuild-secret:v1:")&&typeof migrationSecretRef==="string"&&migrationSecretRef.startsWith("zoebuild-secret:v1:")&&secretRef!==migrationSecretRef);
  const database=deriveAppDatabaseNames(scope.projectId,"verification",allocationId).database;
  need(c.database===database);
  const plan=parseExistingDataCopyPlan(c.existingDataVerification);need(plan&&isDeepStrictEqual(plan.baseline,plan.target));
  const secret=process.env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET;need(typeof secret==="string"&&secret.length>=32);
  const publicationBindingSha256=publicationDatabaseBindingSha256(scope,expectedGeneration,plan.target);
  const binding=verificationMigrationBindingFingerprint(scope,{id:allocation.id,providerRef:allocationId,secretRef,migrationSecretRef,database,clusterSystemId,expiresAtMs},secret,plan,publicationBindingSha256);
  const runtimePlan=runtimeVerificationPlan(createStandaloneRenderSmokePlan());
  const runtimeBinding=verificationRuntimeBindingFingerprint(binding,runtimePlan,secret);
  // The same non-pooled project ownership is held by the live database build
  // and edits. Loss of ownership stops its subsequent authorization checks.
  const owner=await acquireZoeGenerationOwnership(scope.projectId);if(!owner)return true;
  try{
   await owner.check();
   need(isDeepStrictEqual(first,await list()));
   const clock=await client.$queryRaw<Array<{now:Date}>>`SELECT clock_timestamp() AS now`;
   need(clock.length===1&&clock[0]?.now instanceof Date&&Number.isFinite(clock[0].now.getTime())&&(clock[0].now.getTime()>=expiresAtMs||command.terminalAlreadyFailed===true&&await command.authorized()));
   const admin=configuredStandaloneDatabaseAdmin(process.env);need(clusterSystemId===admin.fence.applicationSystemId);
   await verifyStandaloneDatabaseAdmission(client,admin);
   const owned=()=>client.buildProject.findFirst({where:{id:scope.projectId,stackId:"tanstack-start-v1",codeProject:{ownerId:scope.ownerId,visibility:"private",scopeKind:"personal"}},select:{id:true}});
   need(await owned());
   const ids=[`copy:${scope.attemptId}`,scope.attemptId,`runtime:${scope.attemptId}`];
   const children=()=>client.buildRun.findMany({where:{id:{in:ids}},orderBy:{id:"asc"}});
   const runs=await children();
   for(const r of runs){
    const m=r.meta;
    need(r.buildProjectId===scope.projectId&&r.sourceVersion===scope.sourceVersion&&m&&typeof m==="object"&&!Array.isArray(m)&&m.kind===r.provider&&m.ownerId===scope.ownerId&&m.resourceId===allocation.id&&m.snapshotSha256===scope.snapshotSha256);
    if(r.id===ids[0])need(r.operation==="migrate"&&r.provider==="zoebuild-existing-data-copy-v1"&&m.allocationId===allocationId&&isDeepStrictEqual(m.plan,plan));
    else if(r.id===ids[1])need(r.operation==="migrate"&&r.provider==="zoebuild-verification-migration-v1"&&m.bindingFingerprint===binding&&isDeepStrictEqual(parseExpectedMigrationHistory(m.history),plan.target));
    else need(r.id===ids[2]&&r.operation==="test"&&r.provider==="zoebuild-verification-runtime-v1"&&m.operationId===scope.attemptId&&m.publicationBindingSha256===publicationBindingSha256&&m.bindingFingerprint===runtimeBinding&&m.browserSha256===runtimePlan.browserSha256&&m.apiSha256===runtimePlan.apiSha256&&m.readbackSha256===runtimePlan.readbackSha256&&m.verificationMode===runtimePlan.verificationMode&&!("executionId" in m)&&!("checkpointSha256" in m));
    need(r.status==="running"||r.status==="queued"?r.completedAt===null&&r.errorCode===null:r.completedAt!==null);
   }
   const copy=runs.find(r=>r.id===ids[0]),migration=runs.find(r=>r.id===ids[1]),runtime=runs.find(r=>r.id===ids[2]);
   need((!copy||copy.status!=="queued")&&(!migration||copy?.status==="succeeded")&&(!runtime||migration?.status==="succeeded"&&runtime.status!=="queued"));
   need(await confirmRunnerQuiescent(scope));
   await owner.check();need(isDeepStrictEqual(first,await list())&&isDeepStrictEqual(runs,await children())&&await owned()&&await command.seal());
   const authorize=async()=>{await owner.check();return !!await owned()&&await command.authorized();};
   need(await authorize()&&isDeepStrictEqual(first,await list()));
   await assertVerificationAllocationQuiescent(admin,{projectId:scope.projectId,database,allocationId});
   // A committed fence is idempotent; the physical retirement below is not.
   await fenceIndependentVerificationDatabase(admin.connect,admin.fence,{projectId:scope.projectId,allocationId});
   need(await authorize()&&await confirmRunnerQuiescent(scope));
   await client.$transaction(async tx=>{
    need(await authorize()&&isDeepStrictEqual(runs,await tx.buildRun.findMany({where:{id:{in:ids}},orderBy:{id:"asc"}})));
    for(const r of runs){
     if(r.status!=="running"&&r.status!=="queued")continue;
     const done=await tx.buildRun.updateMany({where:{id:r.id,buildProjectId:scope.projectId,sourceVersion:scope.sourceVersion,provider:r.provider,operation:r.operation,status:r.status,completedAt:null,errorCode:null,meta:{equals:r.meta as Prisma.InputJsonObject}},data:{status:"canceled",completedAt:new Date(),errorCode:CANCELED,summary:"Isolated publication work fenced; not verified"}});need(done.count===1);
    }
   });
   need(await authorize()&&isDeepStrictEqual(first,await list()));
   await retireVerificationAllocation({client:databaseAuthority(client),scope,resourceId:allocation.id,admin,authorize:async candidate=>isDeepStrictEqual(candidate,scope)&&await authorize()});
  }finally{await owner.close();}
 }catch{/* Preserve any uncertain journal/physical state. Never replay DDL. */}
 return true;
}
