import type {Prisma} from "@zoeskoul/db";
import {MediaHttpError} from "@zoeskoul/storage-core/error";
import {projectLibraryReplacementName,projectAssetDefaultName,isProjectAssetNameForMime} from "@zoeskoul/storage-core/projectFileOrganizationContract";
import type {MultipartScope as ManagedBinaryScope} from "@zoeskoul/storage-core/durableOriginalMultipart";

type Asset=Readonly<{id:string;mimeType:string;folderId:string|null;displayName:string|null;originalFileName?:string|null}>;
const conflict=()=>new MediaHttpError(409,"BUILD_PROJECT_FILE_CONFLICT");
function activeName(tx:Prisma.TransactionClient,scope:ManagedBinaryScope,folderId:string|null,displayName:string,except:string[]){
 return tx.buildMediaAsset.findFirst({where:{...scope,visibility:"private",state:"ready",kind:{in:["image","video","file"]},folderId,trashedAt:null,id:{notIn:except},OR:[{displayName},{displayName:null,originalFileName:displayName}]},select:{id:true}});
}

/** The promoted file may still own the original label. Keep that file
 * intact and give the returning original a distinct, selectable Files name. */
export async function restoredLibraryName(tx:Prisma.TransactionClient,scope:ManagedBinaryScope,asset:Asset){
 const name=asset.displayName??projectAssetDefaultName(asset);
 if(!await activeName(tx,scope,asset.folderId,name,[asset.id]))return {};
 const dot=name.lastIndexOf(".");
 const suffix=" (restored)"+name.slice(dot);
 const displayName=name.slice(0,Math.min(dot,240-suffix.length)).trimEnd()+suffix;
 if(!isProjectAssetNameForMime(displayName,asset.mimeType)||await activeName(tx,scope,asset.folderId,displayName,[asset.id]))throw conflict();
 return {displayName};
}

/** One canonical metadata swap for both unlinked library replacements and
 * verified source promotions. Call only in the owning Serializable transaction.
 * Never overwrite the old object, release storage or mutate historical pins. */
export async function promoteProjectLibraryReplacement(tx:Prisma.TransactionClient,scope:ManagedBinaryScope,source:Asset,replacement:Asset,active:Prisma.BuildMediaAssetWhereInput,previousTrash:Date|null=null,sourceTrashVersion?:number){
 if(source.id===replacement.id)throw conflict();
 if(source.folderId!==null&&!await tx.buildProjectFileFolder.findFirst({where:{...scope,trashRootId:null,id:source.folderId},select:{id:true}}))throw new MediaHttpError(404,"BUILD_PROJECT_FILE_NOT_FOUND");
 let displayName:string;try{displayName=projectLibraryReplacementName(source,replacement);}catch{throw new MediaHttpError(400,"BUILD_PROJECT_FILE_INVALID");}
 const organization={folderId:source.folderId,displayName};
 if(await activeName(tx,scope,source.folderId,displayName,[source.id,replacement.id]))throw conflict();
 const stamp=previousTrash??new Date();
 if((await tx.buildMediaAsset.updateMany({where:{...active,...scope,id:replacement.id,folderId:replacement.folderId,displayName:replacement.displayName},data:organization})).count!==1)throw conflict();
 if(!previousTrash||sourceTrashVersion!==undefined){
  const changed=await tx.buildMediaAsset.updateMany({
   where:{...active,...scope,id:source.id,folderId:source.folderId,displayName:source.displayName,trashedAt:previousTrash,...(sourceTrashVersion===undefined?{}:{sourceTrashVersion:null})},
   data:{...(!previousTrash?{trashedAt:stamp}:{}),...(sourceTrashVersion===undefined?{}:{sourceTrashVersion})},
  });
  if(changed.count!==1)throw conflict();
 }
 return {organization,stamp};
}
