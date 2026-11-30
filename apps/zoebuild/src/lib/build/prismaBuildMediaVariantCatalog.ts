import "server-only";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {Prisma} from "@zoeskoul/db";
import {BuildMediaStorageError,type BuildMediaVariantRepository,type BuildMediaVariantRecord} from "@zoeskoul/build-application";

/** Only trusted server callers can bind a catalog. Every write rechecks source scope. */
export function createPrismaBuildMediaVariantCatalog():BuildMediaVariantRepository {
  return {
    async find(identity){return prisma.buildMediaVariant.findFirst({where:{identity,source:{state:"ready",visibility:"private",buildProject:{status:{not:"archived"},codeProject:{archivedAt:null}}}}});},
    async insertIfAbsent(row:BuildMediaVariantRecord){
      try{
        return await prisma.$transaction(async tx=>{
          const source=await tx.buildMediaAsset.findFirst({where:{id:row.sourceAssetId,ownerId:row.ownerId,buildProjectId:row.buildProjectId,sha256:row.sourceSha256,state:"ready",visibility:"private",buildProject:{status:{not:"archived"},codeProject:{ownerId:row.ownerId,archivedAt:null}}},select:{id:true}});
          if(!source)throw new BuildMediaStorageError("BUILD_MEDIA_ACCESS_DENIED");
          const existing=await tx.buildMediaVariant.findUnique({where:{identity:row.identity}});
          return existing??await tx.buildMediaVariant.create({data:row});
        },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
      }catch(error){
        if(error&&typeof error==="object"&&"code" in error&&error.code==="P2002"){
          const existing=await prisma.buildMediaVariant.findUnique({where:{identity:row.identity}});
          if(existing)return existing;
        }
        throw error;
      }
    },
  };
}
