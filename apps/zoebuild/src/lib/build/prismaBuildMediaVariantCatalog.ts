import "server-only";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {lockPlatformResourceAccount,meteredMediaVariantOperation,settleMeteredMediaVariantInTransaction} from "@zoeskoul/platform-server/billing/platformResourceLedger";
import {Prisma} from "@zoeskoul/db";
import {BuildMediaStorageError,type BuildMediaVariantRepository,type BuildMediaVariantRecord} from "@zoeskoul/build-application";

/** Only trusted server callers can bind a catalog. Every write rechecks source scope. */
export function createPrismaBuildMediaVariantCatalog(meteredOwnerId?:string):BuildMediaVariantRepository {
  return {
    async find(identity){return prisma.buildMediaVariant.findFirst({where:{identity,source:{state:"ready",visibility:"private",buildProject:{status:{not:"archived"},codeProject:{archivedAt:null}}}}});},
    async insertIfAbsent(row:BuildMediaVariantRecord){
      try{
        return await prisma.$transaction(async tx=>{
          if(meteredOwnerId!==undefined){
            if(row.ownerId!==meteredOwnerId)throw new BuildMediaStorageError("BUILD_MEDIA_ACCESS_DENIED");
            await lockPlatformResourceAccount(tx,meteredMediaVariantOperation(row));
            const attempt=await tx.buildMediaOptimizationAttempt.findFirst({where:{identity:row.identity,ownerId:row.ownerId,buildProjectId:row.buildProjectId,sourceAssetId:row.sourceAssetId,sourceSha256:row.sourceSha256,profileId:row.profileId,state:{in:["reserved","ready"]}}});
            if(!attempt)throw Error("MEDIA_VARIANT_STORAGE_INTENT_REQUIRED");
          }
          const source=await tx.buildMediaAsset.findFirst({where:{id:row.sourceAssetId,ownerId:row.ownerId,buildProjectId:row.buildProjectId,sha256:row.sourceSha256,state:"ready",visibility:"private",buildProject:{status:{not:"archived"},codeProject:{ownerId:row.ownerId,archivedAt:null}}},select:{id:true}});
          if(!source)throw new BuildMediaStorageError("BUILD_MEDIA_ACCESS_DENIED");
          const existing=await tx.buildMediaVariant.findUnique({where:{identity:row.identity}});
          if(existing && (Object.keys(row) as (keyof BuildMediaVariantRecord)[]).some(key=>row[key]!==existing[key]))
            throw new BuildMediaStorageError("BUILD_MEDIA_VARIANT_IMMUTABLE_CONFLICT");
          const committed=existing??await tx.buildMediaVariant.create({data:row});
          if(meteredOwnerId!==undefined){
            await settleMeteredMediaVariantInTransaction(tx,{ownerId:row.ownerId,identity:row.identity,actualBytes:BigInt(row.byteLength)});
            await tx.buildMediaOptimizationAttempt.updateMany({where:{identity:row.identity,ownerId:row.ownerId,state:"reserved"},data:{state:"ready",finishedAt:new Date()}});
          }
          return committed;
        },{isolationLevel:meteredOwnerId===undefined?Prisma.TransactionIsolationLevel.Serializable:Prisma.TransactionIsolationLevel.ReadCommitted});
      }catch(error){
        if(meteredOwnerId===undefined&&error&&typeof error==="object"&&"code" in error&&error.code==="P2002"){
          const existing=await prisma.buildMediaVariant.findUnique({where:{identity:row.identity}});
          if(existing)return existing;
        }
        throw error;
      }
    },
  };
}
