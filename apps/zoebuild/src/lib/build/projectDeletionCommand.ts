import "server-only";
import {createHash,randomUUID} from "node:crypto";
import {type Prisma,type PrismaClient} from "@zoeskoul/db";
import {acquireZoeGenerationOwnership} from "@zoeskoul/db/zoe-generation-ownership";
import {requireRunnerActorKey} from "../server/runnerActorKey";
import {drainTrustedReactProjectPreviewsAtRunner} from "./reactPreviewRunnerClient";
import {assessOwnedBuildProjectDeletion,BuildProjectDeleteBlockedError,finalizeOwnedBuildProjectDeletion} from "./deleteOwnedBuildProject";
import {thumbnailKey} from "./projectThumbnailIdentity";
import {retireObject} from "@zoeskoul/storage-client/client";
import {createZoeBuildThumbnailReclamationStore} from "./cloudflareR2MediaServer";
import {requestPagesOriginRetirementInTransaction} from "./reactPreviewPagesProvision";
import {PAGES_PREVIEW_PROVIDER} from "./reactPreviewPagesProvisionCore";
import {requestFlyOriginRetirementInTransaction} from "./reactPreviewFlyProvision";

export const PROJECT_DELETION_PROVIDER="zoebuild-project-deletion-v1";
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
type Input=Readonly<{ownerId:string;buildProjectId:string;expectedTitle:string}>;
type Command=Input & Readonly<{operationId:string;kind:typeof PROJECT_DELETION_PROVIDER;sourceVersion:number;thumbnailNextVersion:number}>;
const idFor=(projectId:string)=>`project-delete:${createHash("sha256").update(projectId).digest("hex")}`;
const identity=(projectId:string)=>({id:idFor(projectId),buildProjectId:projectId,operation:"cleanup" as const,provider:PROJECT_DELETION_PROVIDER});
const active={status:{in:["queued","running"] as ("queued"|"running")[]},completedAt:null};
const ownedArchive=(ownerId:string)=>({status:"archived" as const,codeProject:{ownerId,archivedAt:{not:null}}});
const include={buildProject:{select:{status:true,codeProject:{select:{ownerId:true,title:true,archivedAt:true,currentVersion:true}}}}} as const;
type Row=Prisma.BuildRunGetPayload<{include:typeof include}>;
function decode(row:Row):Command{
 const m=row.meta as Partial<Command>|null;
 const p=row.buildProject,c=p.codeProject;
 if(row.id!==idFor(row.buildProjectId)||row.operation!=="cleanup"||row.provider!==PROJECT_DELETION_PROVIDER||
    !["queued","running"].includes(row.status)||row.completedAt!==null||p.status!=="archived"||!c.archivedAt||
    !m||typeof m!=="object"||Array.isArray(m)||Object.keys(m).sort().join(",")!=="buildProjectId,expectedTitle,kind,operationId,ownerId,sourceVersion,thumbnailNextVersion"||m.kind!==PROJECT_DELETION_PROVIDER||m.ownerId!==c.ownerId||m.buildProjectId!==row.buildProjectId||m.expectedTitle!==c.title||
    typeof m.operationId!=="string"||!UUID.test(m.operationId)||typeof m.sourceVersion!=="number"||!Number.isSafeInteger(m.sourceVersion)||m.sourceVersion<0||m.sourceVersion!==row.sourceVersion||m.sourceVersion!==c.currentVersion||typeof m.thumbnailNextVersion!=="number"||!Number.isSafeInteger(m.thumbnailNextVersion)||m.thumbnailNextVersion<1||m.thumbnailNextVersion>m.sourceVersion+1)throw Error("BUILD_DELETE_JOURNAL_INVALID");
 return {kind:PROJECT_DELETION_PROVIDER,ownerId:c.ownerId,buildProjectId:row.buildProjectId,expectedTitle:c.title,operationId:m.operationId,sourceVersion:m.sourceVersion,thumbnailNextVersion:m.thumbnailNextVersion};
}
const view=(row:Row)=>{const m=decode(row);return {buildProjectId:m.buildProjectId,title:m.expectedTitle,state:"retiring" as const,errorCode:row.errorCode?"BUILD_DELETE_RECONCILIATION_PENDING":null};};
/** The authorization is the owner's exact confirmation, persisted before any
 * external effect. Generation ownership and the Serializable admission fence
 * are shared with the existing worker. No browser session is retained. */
export async function requestOwnedProjectDeletion(client:PrismaClient,input:Input,ownership=acquireZoeGenerationOwnership):Promise<"pending"|"not-found"|"title-mismatch">{
 if(!input.ownerId.trim()||!input.expectedTitle.trim()||!/^[A-Za-z0-9_-]{1,48}$/.test(input.buildProjectId))return "not-found";
 // Scope before acquiring a project-specific exclusion lock. No lock on a
 // guessed foreign project and no reliance on a browser-supplied actor key.
 const candidate=await client.buildProject.findFirst({where:{id:input.buildProjectId,codeProject:{ownerId:input.ownerId}},select:{codeProject:{select:{title:true}}}});
 if(!candidate)return "not-found";
 if(candidate.codeProject.title!==input.expectedTitle)return "title-mismatch";
 const lock=await ownership(input.buildProjectId);
 if(!lock)throw new BuildProjectDeleteBlockedError("BUILD_DELETE_ACTIVE_WORK");
 try{
  await lock.check();
  return await client.$transaction(async tx=>{
   await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended('zoebuild-fly-preview-capacity-v1',0))`;
   // Re-read the exact owner and title after acquiring the shared lock.
   const current=await tx.buildProject.findFirst({where:{id:input.buildProjectId,codeProject:{ownerId:input.ownerId}},select:{status:true,codeProjectId:true,codeProject:{select:{title:true,archivedAt:true,currentVersion:true}}}});
   if(!current)return "not-found" as const;
   if(current.codeProject.title!==input.expectedTitle)return "title-mismatch" as const;
   const prior=await tx.buildRun.findFirst({where:identity(input.buildProjectId),include});
   if(prior){const command=decode(prior);if(command.ownerId!==input.ownerId||command.expectedTitle!==input.expectedTitle)throw Error("BUILD_DELETE_JOURNAL_INVALID");return "pending" as const;}
   if(current.status==="archived"||current.codeProject.archivedAt)throw Error("BUILD_DELETE_ARCHIVE_CONFLICT");
   const assessed=await assessOwnedBuildProjectDeletion(tx,input,{allowFlyRetirement:true});
   if(assessed.status!=="safe")return assessed.status;
   // Archive BOTH authority rows; all new generation/preview/publish/media
   // admission must fail closed. If any step fails, nothing is committed.
   const code=await tx.codeProject.updateMany({where:{id:current.codeProjectId,ownerId:input.ownerId,title:input.expectedTitle,archivedAt:null,currentVersion:current.codeProject.currentVersion},data:{archivedAt:new Date()}});
   const project=await tx.buildProject.updateMany({where:{id:input.buildProjectId,codeProjectId:current.codeProjectId,status:current.status},data:{status:"archived"}});
   if(code.count!==1||project.count!==1)throw Error("BUILD_DELETE_CONCURRENT_CHANGE");
   const meta:Command={kind:PROJECT_DELETION_PROVIDER,...input,operationId:randomUUID(),sourceVersion:current.codeProject.currentVersion,thumbnailNextVersion:1};
   await tx.buildRun.create({data:{...identity(input.buildProjectId),status:"queued",summary:"Project deletion requested",sourceVersion:meta.sourceVersion,meta}});
   await requestFlyOriginRetirementInTransaction(tx,input.buildProjectId);
   await requestPagesOriginRetirementInTransaction(tx,input.buildProjectId);
   await lock.check();
   return "pending" as const;
  },{isolationLevel:"Serializable",timeout:15000});
 }finally{await lock.close();}
}
/** Owner-scoped status, including archived projects; no source or secret data. */
export async function readOwnedProjectDeletion(client:PrismaClient,ownerId:string,projectId:string){
 const row=await client.buildRun.findFirst({where:{...identity(projectId),...active,buildProject:ownedArchive(ownerId)},include});
 return row?view(row):null;
}
export async function listOwnedProjectDeletions(client:PrismaClient,ownerId:string){
 const rows=await client.buildRun.findMany({where:{operation:"cleanup",provider:PROJECT_DELETION_PROVIDER,...active,buildProject:ownedArchive(ownerId)},include,orderBy:[{createdAt:"desc"},{id:"asc"}]});
 return rows.map(row=>{
  try{return view(row);}catch{return {buildProjectId:row.buildProjectId,title:row.buildProject.codeProject.title,state:"retiring" as const,errorCode:"BUILD_DELETE_RECONCILIATION_PENDING"};}
 });
}
const defaultPort={ownership:acquireZoeGenerationOwnership,actor:requireRunnerActorKey,drain:drainTrustedReactProjectPreviewsAtRunner,reclaimThumbnail:async(key:string)=>createZoeBuildThumbnailReclamationStore().removeThumbnail(key)};
type Port=typeof defaultPort;
/** One attempt, including restart recovery. The exact cleanup run is the only
 * active run omitted from safety evaluation. An ambiguous drain is retried with
 * the same operation ID; no release is sent for a durable deletion barrier. */
export async function advanceOwnedProjectDeletion(client:PrismaClient,projectId:string,port:Port=defaultPort){
 const lock=await port.ownership(projectId);if(!lock)return "busy" as const;
 try{
  await lock.check();
  const row=await client.buildRun.findFirst({where:{...identity(projectId),...active},include});
  if(!row)return "gone" as const;
  let cmd=decode(row),where={...identity(projectId),...active,meta:{equals:cmd},buildProject:ownedArchive(cmd.ownerId)};
  let checked:boolean;
  try{checked=await client.$transaction(async tx=>{
   // No remote work is admitted while an independent resource or run remains.
   const checked=await assessOwnedBuildProjectDeletion(tx,cmd,{allowFlyRetirement:true,deletionRunId:row.id});
   if(checked.status!=="safe")throw Error("BUILD_DELETE_IDENTITY_CHANGED");
   return !checked.project.resources.some(r=>r.type==="preview_origin"&&[ "zoebuild-fly-preview-v1",PAGES_PREVIEW_PROVIDER].includes(r.provider)&&r.status!=="deleted");
  },{isolationLevel:"Serializable"});}catch(error){
   if(!(error instanceof BuildProjectDeleteBlockedError))throw error;
   await client.buildRun.updateMany({where,data:{errorCode:error.code}});
   return "deferred" as const;
  }
  if(!checked){await client.buildRun.updateMany({where,data:{errorCode:null}});return "retiring" as const;}
  const marked=await client.buildRun.updateMany({where,data:{status:"running",startedAt:row.startedAt??new Date(),errorCode:null}});
  if(marked.count!==1)throw Error("BUILD_DELETE_JOURNAL_CHANGED");
  let stage:"runner"|"storage"|"database"="runner";
  try{
   await lock.check();
   const actorKey=await port.actor(cmd.ownerId);
   const drained=await port.drain({actorKey,buildProjectId:projectId,deletionOperationId:cmd.operationId});
   if(drained.ok!==true||typeof drained.drainId!=="string"||!drained.drainId.startsWith("drain_")||!Number.isSafeInteger(drained.stoppedCount)||drained.stoppedCount<0)throw Error("BUILD_DELETE_DRAIN_UNVERIFIED");
   // All saved versions (including removed history rows) have deterministic
   // keys. Bounded, durable cursor prevents a large history monopolizing the
   // worker; a lost response rechecks the same exact key, never another owner.
   stage="storage";
   const end=Math.min(cmd.sourceVersion,cmd.thumbnailNextVersion+7);
   if(cmd.thumbnailNextVersion<=end){
    for(let v=cmd.thumbnailNextVersion;v<=end;v++){
     await lock.check();
     if(process.env.ZOESTORAGE_INTERNAL_URL!==undefined){
       await retireObject({action:"thumbnail",ownerId:cmd.ownerId,buildProjectId:projectId,sourceVersion:v,operationId:cmd.operationId});
     }else await port.reclaimThumbnail(thumbnailKey({userId:cmd.ownerId,buildProjectId:projectId,sourceVersion:v}));
    }
    await lock.check();
    const next={...cmd,thumbnailNextVersion:end+1};
    const saved=await client.buildRun.updateMany({where,data:{meta:next}});
    if(saved.count!==1)throw Error("BUILD_DELETE_JOURNAL_CHANGED");
    cmd=next;where={...where,meta:{equals:cmd}};
    if(cmd.thumbnailNextVersion<=cmd.sourceVersion)return "retiring" as const;
   }
   stage="database";
   await lock.check();
   await client.$transaction(async tx=>{
    const fresh=await tx.buildRun.findFirst({where,include});
    if(!fresh||decode(fresh).operationId!==cmd.operationId||cmd.thumbnailNextVersion!==cmd.sourceVersion+1)throw Error("BUILD_DELETE_JOURNAL_CHANGED");
    await finalizeOwnedBuildProjectDeletion(tx,cmd,row.id);
    await lock.check();
   },{isolationLevel:"Serializable",timeout:15000});
   return "deleted" as const;
  }catch(error){
   // Only a still-existing exact journal may be updated. A lost successful
   // commit is recovered as absent on the next scan; never recreate a project.
   const code=error instanceof BuildProjectDeleteBlockedError?error.code:stage==="runner"?"BUILD_DELETE_RUNNER_UNAVAILABLE":stage==="storage"?"BUILD_DELETE_STORAGE_UNAVAILABLE":"BUILD_DELETE_DATABASE_UNAVAILABLE";
   await client.buildRun.updateMany({where,data:{errorCode:code}});
   return "deferred" as const;
  }
 }finally{await lock.close();}
}
/** Same independently managed process as generation and Fly retirement. */
export function startProjectDeletionSupervisor(client:PrismaClient){
 if(process.env.ZOEBUILD_GENERATION_WORKER_PROCESS!=="1"||!process.argv[1]?.endsWith("/zoebuild-generation-worker.cjs")||process.argv[2]!=="--run"||process.env.NODE_ENV==="test"||process.env.NEXT_RUNTIME||process.env.NEXT_PHASE==="phase-production-build"||process.env.NEXT_PRIVATE_BUILD_WORKER==="1"||process.env.ZOEBUILD_BUILD_CHECK==="1")throw Error("GENERATION_WORKER_RUNTIME_REQUIRED");
 let stopping=false,cursor="",timer:ReturnType<typeof setTimeout>|undefined,inFlight:Promise<void>|undefined;
 const scan=async()=>{
  const rows=await client.buildRun.findMany({where:{operation:"cleanup",provider:PROJECT_DELETION_PROVIDER,...active,id:{gt:cursor}},select:{id:true,buildProjectId:true},orderBy:{id:"asc"},take:8});
  if(!rows.length){cursor="";return;}
  for(const row of rows){if(stopping)return;cursor=row.id;try{await advanceOwnedProjectDeletion(client,row.buildProjectId);}catch{console.warn("BUILD_DELETE_RECONCILIATION_UNAVAILABLE");}}
 };
 const tick=()=>{if(stopping)return;inFlight=scan().catch(()=>{console.warn("BUILD_DELETE_SCAN_UNAVAILABLE");}).finally(()=>{inFlight=undefined;if(!stopping)timer=setTimeout(tick,10000);});};
 tick();return {async stop(){stopping=true;if(timer)clearTimeout(timer);await inFlight;}};
}
