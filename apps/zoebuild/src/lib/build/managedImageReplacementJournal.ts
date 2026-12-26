import "server-only";
import {createHash,randomUUID} from "node:crypto";
import type {QuickSupportActor} from "./quickSupport";
import type {Prisma,PrismaClient} from "@zoeskoul/db";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {buildMediaOptimizationProfile} from "@zoeskoul/build-application";
import {ZOEBUILD_PROJECT_LIMITS} from "@zoeskoul/build-executor-contracts";
import {ManagedBinaryRevisionError,type ManagedBinaryScope} from "./managedBinaryRevision";
import {readManagedBinaryRevisionInTransaction} from "./readManagedBinaryRevisionInTransaction";
import {indexManagedSourceAssets,managedSourceAssetIdentity} from "./managedSourceAssetLinks";
import {generalManagedProjectEligible} from "./managedBinaryPrismaPolicy";
import {indexedReplacementBindings} from "./managedBinaryNativePlacement";
import {readManagedReplacementAsset,readManagedReplacementSource} from "./managedImageReplacementOrganization";
import {requireWritableMediaProject} from "./prismaBuildMediaCatalog";
import {projectAssetDefaultName} from "./projectFileOrganizationContract";
import {replacementMediaKind,supportsOriginalMediaReplacement,supportsOriginalImageReplacement,IMAGE_REPLACEMENT_PROVIDER,IMAGE_REPLACEMENT_ASSET,parseImageReplacementRecord,sameImageReplacementCommand,nextImageReplacementReadRecovery,type ImageReplacementCommand,type ImageReplacementRecord,type ImageReplacementStatus} from "./managedImageReplacementCommand";
import type {ManagedImageReplacementPromotion} from "./managedImageReplacementPromotion";
const fail=(code:string):never=>{throw new ManagedBinaryRevisionError(code);};
const idFor=(scope:ManagedBinaryScope,operationId:string)=>"media-replacement:"+createHash("sha256").update(JSON.stringify([scope.ownerId,scope.buildProjectId,operationId])).digest("hex");
const scopeWhere=(scope:ManagedBinaryScope)=>({buildProjectId:scope.buildProjectId,operation:"build" as const,provider:IMAGE_REPLACEMENT_PROVIDER,buildProject:{status:{not:"archived" as const},codeProject:{ownerId:scope.ownerId,archivedAt:null}}});
const select={id:true,meta:true,status:true,sourceVersion:true,errorCode:true} as const;
type Row={id:string;meta:unknown;status:ImageReplacementStatus["state"];sourceVersion:number|null;errorCode:string|null};
function publicStatus(scope:ManagedBinaryScope,row:Row):ImageReplacementStatus{
 const m=parseImageReplacementRecord(row.meta);
 if(!m||m.ownerId!==scope.ownerId||row.id!==idFor(scope,m.operationId)||row.sourceVersion!==m.baseVersion)return fail("MANAGED_REPLACEMENT_JOURNAL_INVALID");
 return {operationId:m.operationId,sourceAssetId:m.sourceAssetId,replacementAssetId:m.replacementAssetId,baseVersion:m.baseVersion,state:row.status,code:row.errorCode??(row.status==="queued"?m.readRecovery?.code??null:null),sourceVersion:row.status==="succeeded"?m.baseVersion+1:null};
}
async function linkedSource(tx:Prisma.TransactionClient,scope:ManagedBinaryScope,selection:{nodeId:string;baseVersion:number}|{sourceAssetId:string;baseVersion?:number}){
 const {baseVersion}=selection;
 await requireWritableMediaProject(tx,scope);
 const head=await tx.buildProject.findFirst({where:{id:scope.buildProjectId,status:{not:"archived"},codeProject:{ownerId:scope.ownerId,archivedAt:null}},select:{stackId:true,codeProject:{select:{currentVersion:true,visibility:true,shareToken:true}}}});
 if(!head||!generalManagedProjectEligible(head)||head.codeProject.currentVersion<1||(baseVersion!==undefined&&baseVersion!==head.codeProject.currentVersion))return fail("MANAGED_REPLACEMENT_PROMOTION_BASE_CHANGED");
 const version=head.codeProject.currentVersion;
 const prior=await readManagedBinaryRevisionInTransaction(tx,{scope,sourceVersion:version});
 if(prior?.kind!=="managed")return fail("MANAGED_REPLACEMENT_LINKS_UNAVAILABLE");
 const revision=prior.revision;
 // Use one verified snapshot and one index for Code, Manage and admission.
 const index=indexManagedSourceAssets({scope,previous:revision,baseVersion:version});
 const sourceAssetId="sourceAssetId" in selection?selection.sourceAssetId:sourceFromNode(index,selection.nodeId);
 if(!IMAGE_REPLACEMENT_ASSET.test(sourceAssetId))return fail("MANAGED_REPLACEMENT_PROMOTION_INVALID");
 const linked=indexedReplacementBindings(index,sourceAssetId);
 const source=await readManagedReplacementSource(tx,scope,sourceAssetId);
 if(linked.some(b=>managedSourceAssetIdentity(b).sha256!==source.sha256))return fail("MANAGED_REPLACEMENT_PROMOTION_ASSET_CHANGED");
 const profiles=[...new Set(linked.flatMap(b=>b.variant?[b.variant.profileId]:[]))];
 const kind=replacementMediaKind(source.mimeType);
 if(!kind||profiles.some(p=>buildMediaOptimizationProfile(p).sourceKind!==kind)||linked.some(b=>!b.variant&&b.mimeType!==source.mimeType))return fail("MANAGED_REPLACEMENT_LINKS_INVALID");
 const linkedIds=[...index.byAssetId.keys()];
 return {sourceAssetId,source,version,profiles,linkedIds,sourceName:source.native?linked[0]!.path:source.displayName??projectAssetDefaultName(source)};
}
function sourceFromNode(index:ReturnType<typeof indexManagedSourceAssets>,nodeId:string){
 const linked=index.byNodeId.get(nodeId);
 if(!linked||!replacementMediaKind(linked.mimeType))return fail("MANAGED_REPLACEMENT_LINKS_UNAVAILABLE");
 return managedSourceAssetIdentity(linked).assetId;
}
const canOptimize=(mime:string,profiles:readonly string[])=>supportsOriginalImageReplacement(mime)&&profiles.every(p=>p==="image-card-v1"||p==="image-hero-v1");
/** Resolve a Code selection by the exact verified node identity, never by
 * path resemblance, filename or a client-provided object key. */
export async function resolveManagedReplacementSourceId(tx:Prisma.TransactionClient,scope:ManagedBinaryScope,selection:{nodeId:string;baseVersion:number}|{path:string;baseVersion:number}){
 const {baseVersion}=selection;
 const row=await readManagedBinaryRevisionInTransaction(tx,{scope,sourceVersion:baseVersion});
 if(row?.kind!=="managed")return fail("MANAGED_REPLACEMENT_LINKS_UNAVAILABLE");
 const links=indexManagedSourceAssets({scope,previous:row.revision,baseVersion});
 if("nodeId" in selection)return sourceFromNode(links,selection.nodeId);
 const linked=row.revision.bindings.find(b=>b.path===selection.path);
 if(!linked||!replacementMediaKind(linked.mimeType))return fail("MANAGED_REPLACEMENT_LINKS_UNAVAILABLE");
 return managedSourceAssetIdentity(linked).assetId;
}
/** Paged owner-only selection. Existing compatible derivatives are reusable;
 * otherwise the worker may invoke the existing local, storage-metered codec.
 * The picker is not proof that optimization will succeed. */
export async function listOwnedImageReplacementCandidates(scope:ManagedBinaryScope,selection:{sourceAssetId:string;baseVersion?:number}|{nodeId:string;baseVersion:number},cursor:string|null){
 if(cursor!==null&&!IMAGE_REPLACEMENT_ASSET.test(cursor))return fail("MANAGED_REPLACEMENT_PROMOTION_INVALID");
 return prisma.$transaction(async tx=>{
  const ctx=await linkedSource(tx,scope,selection);
  const {sourceAssetId}=ctx;
  const kind=replacementMediaKind(ctx.source.mimeType);
  if(!kind)return fail("MANAGED_REPLACEMENT_LINKS_INVALID");
  const supportsLocal=canOptimize(ctx.source.mimeType,ctx.profiles);
  const canUpload=supportsLocal||(ctx.profiles.length===0&&supportsOriginalMediaReplacement(ctx.source.mimeType));
  const cached=ctx.profiles.map(profileId=>({variants:{some:{profileId,ownerId:scope.ownerId,buildProjectId:scope.buildProjectId}}}));
  const rows=await tx.buildMediaAsset.findMany({where:{...scope,id:{notIn:ctx.linkedIds,...(cursor?{gt:cursor}:{})},kind,state:"ready",visibility:"private",trashedAt:null,mimeType:ctx.source.mimeType,byteLength:{lte:BigInt(ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes)},sha256:{not:ctx.source.sha256},...(cached.length?{OR:[{AND:cached},...(supportsLocal?[{origin:{in:["uploaded","generated"]}}]:[])]}:{})},orderBy:{id:"asc"},take:41,select:{id:true,mimeType:true,displayName:true,originalFileName:true}});
  return {baseVersion:ctx.version,sourceAssetId,sourceName:ctx.sourceName,mimeType:ctx.source.mimeType,canUpload,items:rows.slice(0,40).map(r=>({id:r.id,name:r.displayName??projectAssetDefaultName(r)})),nextCursor:rows.length>40?rows[39]!.id:null};
 },{isolationLevel:"RepeatableRead"});
}
/** Admission is durable before acknowledgement. The current immutable head
 * and original library metadata are bound once and rechecked by the worker. */
export async function admitOwnedImageReplacement(scope:ManagedBinaryScope,command:ImageReplacementCommand,supportActor?:QuickSupportActor):Promise<ImageReplacementStatus>{
 const admit=()=>prisma.$transaction(tx=>admitOwnedImageReplacementInTransaction(tx,scope,command,supportActor),{isolationLevel:"Serializable"});
 try{return await admit();}
 catch(error){
   // A concurrent admission may win the serializable predicate or unique ID.
   // Re-read the same intent once, never mint a second operation ID.
   if(!error||typeof error!=="object"||!("code" in error)||(error.code!=="P2034"&&error.code!=="P2002"))throw error;
   return admit();
 }
}
/** Call only in an existing serializable owner-admission transaction. */
export async function admitOwnedImageReplacementInTransaction(tx:Prisma.TransactionClient,scope:ManagedBinaryScope,command:ImageReplacementCommand,supportActor?:QuickSupportActor):Promise<ImageReplacementStatus>{
 const id=idFor(scope,command.operationId);
  if(supportActor)await (await import("./quickSupport")).assertProjectFileActor(tx,scope.ownerId,supportActor);
  await requireWritableMediaProject(tx,scope);
  const existing=await tx.buildRun.findFirst({where:{id,...scopeWhere(scope)},select});
  if(existing){const m=parseImageReplacementRecord(existing.meta);if(!m||m.supportSessionHash!==supportActor?.sessionHash||!sameImageReplacementCommand(m,command))return fail("MANAGED_REPLACEMENT_JOURNAL_CONFLICT");return publicStatus(scope,existing);}
  // Reopening the picker can produce a fresh browser UUID. Fence the same
  // logical work inside the canonical serializable journal transaction.
  const pending=await tx.buildRun.findFirst({where:{...scopeWhere(scope),sourceVersion:command.baseVersion,
    status:{in:["queued","running"]},AND:[
      {meta:{path:["sourceAssetId"],equals:command.sourceAssetId}},
      {meta:{path:["replacementAssetId"],equals:command.replacementAssetId}},
    ]},select:{id:true}});
  if(pending)return fail("MANAGED_REPLACEMENT_ALREADY_PENDING");
  const ctx=await linkedSource(tx,scope,command);
  const replacement=await readManagedReplacementAsset(tx,scope,command.replacementAssetId);
  if(ctx.linkedIds.includes(replacement.id)||replacement.mimeType!==ctx.source.mimeType||replacement.sha256===ctx.source.sha256)return fail("MANAGED_REPLACEMENT_PROMOTION_ASSET_CHANGED");
  const kind=replacementMediaKind(replacement.mimeType);
  if(!kind||!await tx.buildMediaAsset.findFirst({where:{...scope,id:replacement.id,kind,state:"ready",visibility:"private",trashedAt:null,sha256:replacement.sha256,byteLength:{lte:BigInt(ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes)}},select:{id:true}}))return fail("MANAGED_REPLACEMENT_PROCESSING_LIMIT");
  const variants=await tx.buildMediaVariant.findMany({where:{...scope,sourceAssetId:replacement.id,sourceSha256:replacement.sha256,profileId:{in:ctx.profiles}},select:{profileId:true}});
  if(ctx.profiles.some(p=>!variants.some(v=>v.profileId===p))&&!canOptimize(replacement.mimeType,ctx.profiles))return fail("MANAGED_REPLACEMENT_VARIANTS_INCOMPLETE");
  const meta:ImageReplacementRecord={...command,...(supportActor?{supportSessionHash:supportActor.sessionHash}:{}),kind:IMAGE_REPLACEMENT_PROVIDER,ownerId:scope.ownerId,sourceSha256:ctx.source.sha256,replacementSha256:replacement.sha256,sourceUpdatedAt:ctx.source.updatedAt,replacementUpdatedAt:replacement.updatedAt,attemptId:null};
  const created=await tx.buildRun.create({data:{id,buildProjectId:scope.buildProjectId,operation:"build",provider:IMAGE_REPLACEMENT_PROVIDER,sourceVersion:command.baseVersion,status:"queued",meta},select});
  return publicStatus(scope,created);
}
export async function readOwnedImageReplacementStatus(scope:ManagedBinaryScope,operationId:string){
 const row=await prisma.buildRun.findFirst({where:{id:idFor(scope,operationId),...scopeWhere(scope)},select});return row?publicStatus(scope,row):null;
}
export async function listOwnedImageReplacementStatuses(scope:ManagedBinaryScope){
 const rows=await prisma.buildRun.findMany({where:scopeWhere(scope),orderBy:[{createdAt:"desc"},{id:"desc"}],take:20,select});return rows.map(row=>publicStatus(scope,row));
}
export type ImageReplacementExecution=Readonly<{runId:string;record:ImageReplacementRecord&{attemptId:string}}>;
const executionWhere=(scope:ManagedBinaryScope,execution:ImageReplacementExecution)=>({id:execution.runId,...scopeWhere(scope),sourceVersion:execution.record.baseVersion,status:"running" as const,errorCode:null,meta:{equals:execution.record}});
export async function claimOwnedImageReplacement(client:PrismaClient,scope:ManagedBinaryScope,runId:string,now=Date.now()):Promise<ImageReplacementExecution|null>{
 const row=await client.buildRun.findFirst({where:{id:runId,...scopeWhere(scope),status:{in:["queued","running"]}},select});
 if(!row)return null;
 const meta=parseImageReplacementRecord(row.meta);
 if(!meta||meta.ownerId!==scope.ownerId||runId!==idFor(scope,meta.operationId)||row.sourceVersion!==meta.baseVersion)return fail("MANAGED_REPLACEMENT_JOURNAL_INVALID");
 const where={id:runId,...scopeWhere(scope),sourceVersion:meta.baseVersion,status:row.status,errorCode:null,meta:{equals:meta}};
 if(row.status==="queued"&&meta.readRecovery){
  if(now>=meta.readRecovery.deadlineAt){await client.buildRun.updateMany({where,data:{status:"failed",errorCode:meta.readRecovery.code??"MANAGED_REPLACEMENT_READ_UNAVAILABLE",completedAt:new Date(now)}});return null;}
  if(now<meta.readRecovery.nextEligibleAt)return null;
 }
 // Preserve the previous worker's identity on upgrade from attempt-bound
 // verification. New commands get a private UUID independent of the browser.
 const record={...meta,attemptId:randomUUID(),verificationId:meta.verificationId??meta.attemptId??randomUUID()};
 const changed=await client.buildRun.updateMany({where,data:{status:"running",startedAt:new Date(now),meta:record}});
 return changed.count===1?{runId,record}:null;
}
export async function assertImageReplacementExecution(client:Pick<PrismaClient,"buildRun">,scope:ManagedBinaryScope,execution:ImageReplacementExecution){
 if(!await client.buildRun.findFirst({where:executionWhere(scope,execution),select:{id:true}}))return fail("MANAGED_REPLACEMENT_EXECUTION_LOST");
}
export function assertImageReplacementAdmission(promotion:ManagedImageReplacementPromotion,scope:ManagedBinaryScope,baseVersion:number,execution:ImageReplacementExecution){
 const m=execution.record;
 if(execution.runId!==idFor(scope,m.operationId)||m.ownerId!==scope.ownerId||m.operationId!==promotion.operationId||m.baseVersion!==baseVersion||m.sourceAssetId!==promotion.source.id||m.replacementAssetId!==promotion.replacement.id||m.sourceSha256!==promotion.source.sha256||m.replacementSha256!==promotion.replacement.sha256||m.sourceUpdatedAt!==promotion.source.updatedAt||m.replacementUpdatedAt!==promotion.replacement.updatedAt)return fail("MANAGED_REPLACEMENT_JOURNAL_CONFLICT");
}
/** Execute in the canonical source transaction. A stale or superseded worker
 * cannot record success; failure rolls back source, pins and library together. */
export async function finishImageReplacementInTransaction(tx:Prisma.TransactionClient,scope:ManagedBinaryScope,execution:ImageReplacementExecution,verificationScope:ManagedImageReplacementPromotion["verificationScope"]){
 const summary=verificationScope==="media-only"?"Media replacement committed. Application runtime verification was not run.":
   verificationScope==="runtime"?"Media replacement committed after runtime verification.":"Media replacement committed.";
 const changed=await tx.buildRun.updateMany({where:executionWhere(scope,execution),data:{status:"succeeded",completedAt:new Date(),summary}});
 if(changed.count!==1)return fail("MANAGED_REPLACEMENT_EXECUTION_LOST");
}
export async function failOwnedImageReplacement(scope:ManagedBinaryScope,execution:ImageReplacementExecution,code:string){
 await prisma.buildRun.updateMany({where:executionWhere(scope,execution),data:{status:"failed",errorCode:code,completedAt:new Date()}});
}

/** Return only the exact fenced running operation to the existing supervisor.
 * The next claim revalidates the saved base and original asset identities. */
export async function deferOwnedImageReplacementRead(client:Pick<PrismaClient,"buildRun">,scope:ManagedBinaryScope,execution:ImageReplacementExecution,now=Date.now(),code?:string):Promise<boolean>{
 const readRecovery=nextImageReplacementReadRecovery(execution.record.readRecovery,now);
 if(!readRecovery)return false;
 const changed=await client.buildRun.updateMany({where:executionWhere(scope,execution),data:{status:"queued",meta:{...execution.record,attemptId:null,readRecovery:{...readRecovery,...(code?{code}:{})}}}});
 return changed.count===1;
}
