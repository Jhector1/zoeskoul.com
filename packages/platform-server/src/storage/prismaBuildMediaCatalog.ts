import type {Prisma} from "@zoeskoul/db";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {isProjectFolderId,isProjectAssetNameForMime} from "@zoeskoul/storage-core/projectFileOrganizationContract";
import {createDurableBuildMediaCatalog, BuildMediaStorageError, type DurableMediaCatalogPort,
  type MediaCatalogRecord, originalMediaByteLengthFromDatabase, originalMediaByteLengthToDatabase} from "@zoeskoul/storage-core/catalog";

type PersistedMediaCatalogRecord=Omit<MediaCatalogRecord,"byteLength">&{byteLength:bigint};
const fromDatabase=(row:PersistedMediaCatalogRecord|null):MediaCatalogRecord|null=>row&&({...row,byteLength:originalMediaByteLengthFromDatabase(row.byteLength)});
const toDatabase=(row:MediaCatalogRecord)=>({...row,byteLength:originalMediaByteLengthToDatabase(row.byteLength)});

// Serializable admission conflicts with a concurrent Serializable deletion
// preflight/final transaction. FK ownership stays intact before any R2 PUT.
export async function requireWritableMediaProject(tx:Prisma.TransactionClient,row:Pick<MediaCatalogRecord,"buildProjectId"|"ownerId">) {
  const project=await tx.buildProject.findFirst({where:{id:row.buildProjectId,status:{not:"archived"},
    codeProject:{ownerId:row.ownerId,archivedAt:null},
    resources:{none:{type:"preview_origin",provider:{in:["zoebuild-fly-preview-v1","zoebuild-cloudflare-pages-preview-v1"]},status:{in:["deleting","deleted"]}}}},
    select:{id:true}});
  if(!project)throw new BuildMediaStorageError("BUILD_MEDIA_ACCESS_DENIED");
}

/** Server-only Prisma persistence for AI4B1 media orchestration. No user-controlled access. */
export function createPrismaBuildMediaCatalog(listKind:"image"|"video"|"all"="image",folderId?:string|null,options?:Readonly<{trash?:boolean;initialFolderId?:string;initialDisplayName?:string}>) {
  const lifecycle=options?.trash?{trashedAt:{not:null},folderTrashId:null}:{trashedAt:null};
  const port:DurableMediaCatalogPort={
    async lookupProjectOwner(id) {
      const p=await prisma.buildProject.findFirst({
        where:{id,status:{not:"archived"}},select:{codeProject:{select:{ownerId:true,archivedAt:true}}},
      });
      return p?.codeProject ?? null;
    },
    async findScoped(scope, assetId) {
      return fromDatabase(await prisma.buildMediaAsset.findFirst({where:{
        id:assetId,buildProjectId:scope.buildProjectId,ownerId:scope.ownerId,
        ...((folderId!==undefined||options?.trash)?{...(folderId!==undefined?{folderId}:{}),...lifecycle,visibility:"private",kind:{in:["image","video","file"]}}:{}),
      }}));
    },
    async reserveImmutable(row) {
      return prisma.$transaction(async tx=>{
        await requireWritableMediaProject(tx,row);
        const initial=options?.initialFolderId;
        if(initial!==undefined){
          if(row.origin!=="uploaded"||!isProjectFolderId(initial)||!await tx.buildProjectFileFolder.findFirst({where:{id:initial,ownerId:row.ownerId,buildProjectId:row.buildProjectId,trashRootId:null},select:{id:true}}))throw new BuildMediaStorageError("BUILD_MEDIA_ACCESS_DENIED");
        }
        const name=options?.initialDisplayName;
        if(name!==undefined&&(row.origin!=="uploaded"||!isProjectAssetNameForMime(name,row.mimeType)))throw new BuildMediaStorageError("BUILD_MEDIA_ACCESS_DENIED");
        await tx.buildMediaAsset.createMany({data:[{...toDatabase(row),...(initial!==undefined?{folderId:initial}:{}),...(name!==undefined?{displayName:name}:{})}],skipDuplicates:true});
        return fromDatabase(await tx.buildMediaAsset.findUnique({where:{id:row.id}}));
      },{isolationLevel:"Serializable"});
    },
    async commitImmutable(row) {
      return prisma.$transaction(async tx=>{
        await requireWritableMediaProject(tx,row);
        // Never create on completion. All immutable fields, including scope
        // and pending state, must match before promotion; ready replay is read-only.
        await tx.buildMediaAsset.updateMany({where:toDatabase(row),data:{state:"ready"}});
        return fromDatabase(await tx.buildMediaAsset.findUnique({where:{id:row.id}}));
      },{isolationLevel:"Serializable"});
    },
    async listScoped(scope,cursor,take) {
      return (await prisma.buildMediaAsset.findMany({
        where:{buildProjectId:scope.buildProjectId,ownerId:scope.ownerId,
          visibility:"private",state:"ready",...lifecycle,...(folderId!==undefined?{folderId}:{}),...(listKind==="all"?{kind:{in:["image","video","file"]}}:{kind:listKind})},
        orderBy:[{createdAt:"desc"},{id:"desc"}],take,
        ...(cursor ? {cursor:{id:cursor},skip:1} : {}),
      })).map(row=>({...row,byteLength:originalMediaByteLengthFromDatabase(row.byteLength)}));
    },
  };
  return createDurableBuildMediaCatalog(port);
}
