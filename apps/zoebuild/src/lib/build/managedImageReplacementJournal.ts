import "server-only";
import {createHash,randomUUID} from "node:crypto";
import type {Prisma,PrismaClient} from "@zoeskoul/db";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {BUILD_MEDIA_LIMITS} from "@zoeskoul/build-application";
import {ManagedBinaryRevisionError,validateManagedBinaryRevision,type ManagedBinaryRevision,type ManagedBinaryScope} from "./managedBinaryRevision";
import {generalManagedProjectEligible} from "./managedBinaryPrismaPolicy";
import {readManagedImageReplacementBindings} from "./managedBinaryNativePlacement";
import {readManagedReplacementAsset} from "./managedImageReplacementOrganization";
import {requireWritableMediaProject} from "./prismaBuildMediaCatalog";
import {projectAssetDefaultName} from "./projectFileOrganizationContract";
import {IMAGE_REPLACEMENT_PROVIDER,IMAGE_REPLACEMENT_ASSET,parseImageReplacementRecord,sameImageReplacementCommand,type ImageReplacementCommand,type ImageReplacementRecord,type ImageReplacementStatus} from "./managedImageReplacementCommand";
import type {ManagedImageReplacementPromotion} from "./managedImageReplacementPromotion";
const fail=(code:string):never=>{throw new ManagedBinaryRevisionError(code);};
const idFor=(scope:ManagedBinaryScope,operationId:string)=>"media-replacement:"+createHash("sha256").update(JSON.stringify([scope.ownerId,scope.buildProjectId,operationId])).digest("hex");
const scopeWhere=(scope:ManagedBinaryScope)=>({buildProjectId:scope.buildProjectId,operation:"build" as const,provider:IMAGE_REPLACEMENT_PROVIDER,buildProject:{status:{not:"archived" as const},codeProject:{ownerId:scope.ownerId,archivedAt:null}}});
const select={id:true,meta:true,status:true,sourceVersion:true,errorCode:true} as const;
type Row={id:string;meta:unknown;status:ImageReplacementStatus["state"];sourceVersion:number|null;errorCode:string|null};
function publicStatus(scope:ManagedBinaryScope,row:Row):ImageReplacementStatus{
 const m=parseImageReplacementRecord(row.meta);
 if(!m||m.ownerId!==scope.ownerId||row.id!==idFor(scope,m.operationId)||row.sourceVersion!==m.baseVersion)return fail("MANAGED_REPLACEMENT_JOURNAL_INVALID");
 return {operationId:m.operationId,sourceAssetId:m.sourceAssetId,replacementAssetId:m.replacementAssetId,baseVersion:m.baseVersion,state:row.status,code:row.errorCode,sourceVersion:row.status==="succeeded"?m.baseVersion+1:null};
}
async function linkedSource(tx:Prisma.TransactionClient,scope:ManagedBinaryScope,sourceAssetId:string,baseVersion?:number){
 await requireWritableMediaProject(tx,scope);
 const head=await tx.buildProject.findFirst({where:{id:scope.buildProjectId,status:{not:"archived"},codeProject:{ownerId:scope.ownerId,archivedAt:null}},select:{stackId:true,codeProject:{select:{currentVersion:true,visibility:true,shareToken:true}}}});
 if(!head||!generalManagedProjectEligible(head)||head.codeProject.currentVersion<1||(baseVersion!==undefined&&baseVersion!==head.codeProject.currentVersion))return fail("MANAGED_REPLACEMENT_PROMOTION_BASE_CHANGED");
 const version=head.codeProject.currentVersion;
 const prior=await tx.buildManagedBinaryRevision.findUnique({where:{buildProjectId_sourceVersion:{buildProjectId:scope.buildProjectId,sourceVersion:version}}});
 if(!prior||prior.ownerId!==scope.ownerId)return fail("MANAGED_REPLACEMENT_LINKS_UNAVAILABLE");
 const revision=validateManagedBinaryRevision(prior.manifest as unknown as ManagedBinaryRevision,scope,version);
 const linked=readManagedImageReplacementBindings({scope,previous:revision,baseVersion:version,sourceAssetId});
 const source=await readManagedReplacementAsset(tx,scope,sourceAssetId);
 if(linked.some(b=>b.variant?.sourceSha256!==source.sha256))return fail("MANAGED_REPLACEMENT_PROMOTION_ASSET_CHANGED");
 const profiles=[...new Set(linked.map(b=>b.variant!.profileId))];
 const linkedIds=[...new Set(revision.bindings.flatMap(b=>b.variant?[b.variant.sourceAssetId]:[]))];
 return {source,version,profiles,linkedIds};
}
const localFormats=["image/png","image/jpeg","image/webp"];
const canOptimize=(mime:string,profiles:readonly string[])=>localFormats.includes(mime)&&profiles.every(p=>p==="image-card-v1"||p==="image-hero-v1");
/** Resolve a Code selection by the exact verified node identity, never by
 * path resemblance, filename or a client-provided object key. */
async function sourceForNode(tx:Prisma.TransactionClient,scope:ManagedBinaryScope,nodeId:string,baseVersion:number){
 const row=await tx.buildManagedBinaryRevision.findUnique({where:{buildProjectId_sourceVersion:{buildProjectId:scope.buildProjectId,sourceVersion:baseVersion}}});
 if(!row||row.ownerId!==scope.ownerId)return fail("MANAGED_REPLACEMENT_LINKS_UNAVAILABLE");
 const revision=validateManagedBinaryRevision(row.manifest as unknown as ManagedBinaryRevision,scope,baseVersion);
 const linked=revision.bindings.find(b=>b.nodeId===nodeId&&b.mimeType.startsWith("image/"));
 if(!linked?.variant)return fail("MANAGED_REPLACEMENT_LINKS_UNAVAILABLE");
 return linked.variant.sourceAssetId;
}
/** Paged owner-only selection. Existing compatible derivatives are reusable;
 * otherwise the worker may invoke the existing local, storage-metered codec.
 * The picker is not proof that optimization will succeed. */
export async function listOwnedImageReplacementCandidates(scope:ManagedBinaryScope,selection:{sourceAssetId:string;baseVersion?:number}|{nodeId:string;baseVersion:number},cursor:string|null){
 if(cursor!==null&&!IMAGE_REPLACEMENT_ASSET.test(cursor))return fail("MANAGED_REPLACEMENT_PROMOTION_INVALID");
 return prisma.$transaction(async tx=>{
  const sourceAssetId="sourceAssetId" in selection?selection.sourceAssetId:await sourceForNode(tx,scope,selection.nodeId,selection.baseVersion);
  if(!IMAGE_REPLACEMENT_ASSET.test(sourceAssetId))return fail("MANAGED_REPLACEMENT_PROMOTION_INVALID");
  const ctx=await linkedSource(tx,scope,sourceAssetId,selection.baseVersion);
  const supportsLocal=canOptimize(ctx.source.mimeType,ctx.profiles);
  const cached=ctx.profiles.map(profileId=>({variants:{some:{profileId,ownerId:scope.ownerId,buildProjectId:scope.buildProjectId}}}));
  const rows=await tx.buildMediaAsset.findMany({where:{...scope,id:{notIn:ctx.linkedIds,...(cursor?{gt:cursor}:{})},kind:"image",state:"ready",visibility:"private",trashedAt:null,mimeType:ctx.source.mimeType,byteLength:{lte:BigInt(BUILD_MEDIA_LIMITS.imageBytes)},sha256:{not:ctx.source.sha256},OR:[{AND:cached},...(supportsLocal?[{origin:{in:["uploaded","generated"]}}]:[])]},orderBy:{id:"asc"},take:41,select:{id:true,mimeType:true,displayName:true,originalFileName:true}});
  return {baseVersion:ctx.version,sourceAssetId,sourceName:ctx.source.displayName??projectAssetDefaultName(ctx.source),mimeType:ctx.source.mimeType,canUpload:supportsLocal,items:rows.slice(0,40).map(r=>({id:r.id,name:r.displayName??projectAssetDefaultName(r)})),nextCursor:rows.length>40?rows[39]!.id:null};
 },{isolationLevel:"RepeatableRead"});
}
/** Admission is durable before acknowledgement. The current immutable head
 * and original library metadata are bound once and rechecked by the worker. */
export async function admitOwnedImageReplacement(scope:ManagedBinaryScope,command:ImageReplacementCommand):Promise<ImageReplacementStatus>{
 return prisma.$transaction(tx=>admitOwnedImageReplacementInTransaction(tx,scope,command),{isolationLevel:"Serializable"});
}
/** Call only in an existing serializable owner-admission transaction. */
export async function admitOwnedImageReplacementInTransaction(tx:Prisma.TransactionClient,scope:ManagedBinaryScope,command:ImageReplacementCommand):Promise<ImageReplacementStatus>{
 const id=idFor(scope,command.operationId);
  await requireWritableMediaProject(tx,scope);
  const existing=await tx.buildRun.findFirst({where:{id,...scopeWhere(scope)},select});
  if(existing){const m=parseImageReplacementRecord(existing.meta);if(!m||!sameImageReplacementCommand(m,command))return fail("MANAGED_REPLACEMENT_JOURNAL_CONFLICT");return publicStatus(scope,existing);}
  const ctx=await linkedSource(tx,scope,command.sourceAssetId,command.baseVersion);
  const replacement=await readManagedReplacementAsset(tx,scope,command.replacementAssetId);
  if(ctx.linkedIds.includes(replacement.id)||replacement.mimeType!==ctx.source.mimeType||replacement.sha256===ctx.source.sha256)return fail("MANAGED_REPLACEMENT_PROMOTION_ASSET_CHANGED");
  if(!await tx.buildMediaAsset.findFirst({where:{...scope,id:replacement.id,kind:"image",state:"ready",visibility:"private",trashedAt:null,sha256:replacement.sha256,byteLength:{lte:BigInt(BUILD_MEDIA_LIMITS.imageBytes)}},select:{id:true}}))return fail("MANAGED_REPLACEMENT_PROCESSING_LIMIT");
  const variants=await tx.buildMediaVariant.findMany({where:{...scope,sourceAssetId:replacement.id,sourceSha256:replacement.sha256,profileId:{in:ctx.profiles}},select:{profileId:true}});
  if(ctx.profiles.some(p=>!variants.some(v=>v.profileId===p))&&!canOptimize(replacement.mimeType,ctx.profiles))return fail("MANAGED_REPLACEMENT_VARIANTS_INCOMPLETE");
  const meta:ImageReplacementRecord={...command,kind:IMAGE_REPLACEMENT_PROVIDER,ownerId:scope.ownerId,sourceSha256:ctx.source.sha256,replacementSha256:replacement.sha256,sourceUpdatedAt:ctx.source.updatedAt,replacementUpdatedAt:replacement.updatedAt,attemptId:null};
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
export async function claimOwnedImageReplacement(client:PrismaClient,scope:ManagedBinaryScope,runId:string):Promise<ImageReplacementExecution|null>{
 const row=await client.buildRun.findFirst({where:{id:runId,...scopeWhere(scope),status:{in:["queued","running"]}},select});
 if(!row)return null;
 const meta=parseImageReplacementRecord(row.meta);
 if(!meta||meta.ownerId!==scope.ownerId||runId!==idFor(scope,meta.operationId)||row.sourceVersion!==meta.baseVersion)return fail("MANAGED_REPLACEMENT_JOURNAL_INVALID");
 const record={...meta,attemptId:randomUUID()};
 const changed=await client.buildRun.updateMany({where:{id:runId,...scopeWhere(scope),sourceVersion:meta.baseVersion,status:row.status,meta:{equals:meta}},data:{status:"running",startedAt:new Date(),meta:record}});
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
export async function finishImageReplacementInTransaction(tx:Prisma.TransactionClient,scope:ManagedBinaryScope,execution:ImageReplacementExecution){
 const changed=await tx.buildRun.updateMany({where:executionWhere(scope,execution),data:{status:"succeeded",completedAt:new Date(),summary:"Verified image replacement committed"}});
 if(changed.count!==1)return fail("MANAGED_REPLACEMENT_EXECUTION_LOST");
}
export async function failOwnedImageReplacement(scope:ManagedBinaryScope,execution:ImageReplacementExecution,code:string){
 await prisma.buildRun.updateMany({where:executionWhere(scope,execution),data:{status:"failed",errorCode:code,completedAt:new Date()}});
}
