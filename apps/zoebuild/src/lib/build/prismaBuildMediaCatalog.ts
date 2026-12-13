import "server-only";
import type {Prisma} from "@zoeskoul/db";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {createDurableBuildMediaCatalog, BuildMediaStorageError, type DurableMediaCatalogPort,
  type MediaCatalogRecord} from "@zoeskoul/build-application";

// Serializable admission conflicts with a concurrent Serializable deletion
// preflight/final transaction. FK ownership stays intact before any R2 PUT.
async function requireWritableMediaProject(tx:Prisma.TransactionClient,row:MediaCatalogRecord) {
  const project=await tx.buildProject.findFirst({where:{id:row.buildProjectId,status:{not:"archived"},
    codeProject:{ownerId:row.ownerId,archivedAt:null},
    resources:{none:{type:"preview_origin",provider:"zoebuild-fly-preview-v1",status:{in:["deleting","deleted"]}}}},
    select:{id:true}});
  if(!project)throw new BuildMediaStorageError("BUILD_MEDIA_ACCESS_DENIED");
}

/** Server-only Prisma persistence for AI4B1 media orchestration. No user-controlled access. */
export function createPrismaBuildMediaCatalog(listKind:"image"|"video"="image") {
  const port:DurableMediaCatalogPort={
    async lookupProjectOwner(id) {
      const p=await prisma.buildProject.findFirst({
        where:{id,status:{not:"archived"}},select:{codeProject:{select:{ownerId:true,archivedAt:true}}},
      });
      return p?.codeProject ?? null;
    },
    async findScoped(scope, assetId) {
      return prisma.buildMediaAsset.findFirst({where:{
        id:assetId,buildProjectId:scope.buildProjectId,ownerId:scope.ownerId,
      }});
    },
    async reserveImmutable(row) {
      return prisma.$transaction(async tx=>{
        await requireWritableMediaProject(tx,row);
        await tx.buildMediaAsset.createMany({data:[row],skipDuplicates:true});
        return tx.buildMediaAsset.findUnique({where:{id:row.id}});
      },{isolationLevel:"Serializable"});
    },
    async commitImmutable(row) {
      return prisma.$transaction(async tx=>{
        await requireWritableMediaProject(tx,row);
        // Never create on completion. All immutable fields, including scope
        // and pending state, must match before promotion; ready replay is read-only.
        await tx.buildMediaAsset.updateMany({where:{...row},data:{state:"ready"}});
        return tx.buildMediaAsset.findUnique({where:{id:row.id}});
      },{isolationLevel:"Serializable"});
    },
    async listScoped(scope,cursor,take) {
      return prisma.buildMediaAsset.findMany({
        where:{buildProjectId:scope.buildProjectId,ownerId:scope.ownerId,
          visibility:"private",state:"ready",kind:listKind},
        orderBy:[{createdAt:"desc"},{id:"desc"}],take,
        ...(cursor ? {cursor:{id:cursor},skip:1} : {}),
      });
    },
  };
  return createDurableBuildMediaCatalog(port);
}
