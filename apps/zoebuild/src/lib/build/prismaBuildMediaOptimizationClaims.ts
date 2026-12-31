import {variantKey} from "@zoeskoul/storage-core/keys";
import "server-only";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {ensureManagedBinaryResourceAccount,lockPlatformResourceAccount,meteredMediaVariantOperation,reserveMeteredMediaVariantInTransaction,settleMeteredMediaVariantInTransaction} from "@zoeskoul/platform-server/billing/platformResourceLedger";
import {Prisma} from "@zoeskoul/db";
import type {BuildMediaOptimizationClaims} from "@zoeskoul/build-application";
import {nextMediaJournalSlot} from "./zoeMediaJournal";

export function createPrismaBuildMediaOptimizationClaims(ownerId:string,generalProjectId:string):BuildMediaOptimizationClaims {
  if(!ownerId||!generalProjectId)throw Error("MEDIA_OPTIMIZATION_OWNER_REFUSED");
  return {
    async reserve(claim){
      if(claim.ownerId!==ownerId || claim.buildProjectId!==generalProjectId)throw Error("MEDIA_OPTIMIZATION_OWNER_REFUSED");
      try{return await prisma.$transaction(async tx=>{
        const key=meteredMediaVariantOperation(claim);
        await ensureManagedBinaryResourceAccount(tx,ownerId);
        await lockPlatformResourceAccount(tx,key);
        if(claim.identity!==variantKey(ownerId,claim.buildProjectId,claim.sourceAssetId,claim.sourceSha256,claim.profileId))throw Error("MEDIA_OPTIMIZATION_IDENTITY_REFUSED");
        const source=await tx.buildMediaAsset.findFirst({where:{id:claim.sourceAssetId,ownerId,buildProjectId:claim.buildProjectId,sha256:claim.sourceSha256,state:"ready",visibility:"private",buildProject:{status:{not:"archived"},codeProject:{ownerId,archivedAt:null}}},select:{id:true}});
        if(!source)throw Error("MEDIA_OPTIMIZATION_SOURCE_REFUSED");
        const existing=await tx.buildMediaOptimizationAttempt.findUnique({where:{identity:claim.identity},select:{identity:true}});
        if(existing)return false;
        const utcDay=new Date().toISOString().slice(0,10);
        const slots=await tx.buildMediaOptimizationAttempt.findMany({where:{ownerId,utcDay},select:{dailySlot:true}});
        const dailySlot=nextMediaJournalSlot(slots);
        const hold=await reserveMeteredMediaVariantInTransaction(tx,claim);
        if(hold.kind==="capacity_required")return false;
        if(hold.kind!=="reserved")throw Error("MEDIA_VARIANT_STORAGE_INTENT_CONFLICT");
        await tx.buildMediaOptimizationAttempt.create({data:{...claim,utcDay,dailySlot,state:"reserved"}});return true;
      },{isolationLevel:Prisma.TransactionIsolationLevel.ReadCommitted});}
      catch(error){if(error&&typeof error==="object"&&"code" in error&&(error.code==="P2002"||error.code==="P2034"))return false;throw error;}
    },
    async settle(identity,state){
      if(state==="uncertain"){
        // Do not release an ambiguous R2 write. Never overwrite a completed
        // catalog transaction if its acknowledgement was lost.
        await prisma.$transaction(async tx=>{
          await lockPlatformResourceAccount(tx,meteredMediaVariantOperation({ownerId,identity}));
          await tx.buildMediaOptimizationAttempt.updateMany({where:{identity,ownerId,buildProjectId:generalProjectId,state:"reserved"},data:{state,finishedAt:new Date()}});
        },{isolationLevel:Prisma.TransactionIsolationLevel.ReadCommitted});
        return;
      }
      await prisma.$transaction(async tx=>{
        await lockPlatformResourceAccount(tx,meteredMediaVariantOperation({ownerId,identity}));
        const attempt=await tx.buildMediaOptimizationAttempt.findFirst({where:{identity,ownerId,buildProjectId:generalProjectId,state:{in:["reserved","ready"]}}});
        const variant=await tx.buildMediaVariant.findFirst({where:{identity,ownerId}});
        if(!attempt||!variant||variant.sourceAssetId!==attempt.sourceAssetId||variant.buildProjectId!==attempt.buildProjectId||variant.sourceSha256!==attempt.sourceSha256||variant.profileId!==attempt.profileId)
          throw Error("MEDIA_VARIANT_STORAGE_RECEIPT_REQUIRED");
        await settleMeteredMediaVariantInTransaction(tx,{ownerId,identity,actualBytes:BigInt(variant.byteLength)});
        await tx.buildMediaOptimizationAttempt.updateMany({where:{identity,ownerId,buildProjectId:generalProjectId,state:"reserved"},data:{state:"ready",finishedAt:new Date()}});
      },{isolationLevel:Prisma.TransactionIsolationLevel.ReadCommitted});
    },
  };
}
