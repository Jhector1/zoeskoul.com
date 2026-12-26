import "server-only";
import type {Prisma,PrismaClient} from "@zoeskoul/db";
import {ManagedBinaryRevisionError,type ManagedBinaryScope} from "./managedBinaryRevision";
import type {ManagedImageReplacementPromotion,ManagedReplacementAsset} from "./managedImageReplacementPromotion";
import {replacementMediaKind,supportsOriginalMediaReplacement} from "./managedImageReplacementCommand";
import {promoteProjectLibraryReplacement} from "./promoteProjectLibraryReplacement";
import {requireWritableMediaProject} from "./prismaBuildMediaCatalog";

const fail=():never=>{throw new ManagedBinaryRevisionError("MANAGED_REPLACEMENT_ORGANIZATION_CHANGED");};
const select={id:true,sha256:true,mimeType:true,folderId:true,displayName:true,updatedAt:true,originalFileName:true} as const;
const where=(scope:ManagedBinaryScope,id:string)=>({...scope,id,kind:{in:["image","video","file"] as ("image"|"video"|"file")[]},visibility:"private",state:"ready",trashedAt:null});
type Reader=Pick<PrismaClient,"buildMediaAsset">;
type SourceReader=Reader&Pick<PrismaClient,"buildManagedBinaryUploadIntent">;
const findLibraryMedia=(client:Reader,scope:ManagedBinaryScope,id:string)=>client.buildMediaAsset.findFirst({where:where(scope,id),select});
export async function readManagedReplacementAsset(client:Reader,scope:ManagedBinaryScope,id:string):Promise<ManagedReplacementAsset>{
 const row=await findLibraryMedia(client,scope,id);
 if(!row||!replacementMediaKind(row.mimeType))return fail();
 return {...row,updatedAt:row.updatedAt.toISOString()};
}
/** An existing native original has no library organization to mutate. The
 * caller must also prove membership in the exact committed source manifest. */
async function readManagedReplacementSourceState(client:SourceReader,scope:ManagedBinaryScope,id:string):Promise<{asset:ManagedReplacementAsset;trashedAt:Date|null;folderTrashId:string|null}>{
 const [row,intent]=await Promise.all([
  client.buildMediaAsset.findFirst({where:{...scope,id,kind:{in:["image","video","file"]},visibility:"private",state:"ready"},select:{...select,origin:true,trashedAt:true,folderTrashId:true}}),
  client.buildManagedBinaryUploadIntent.findFirst({where:{...scope,assetId:id,state:"committed"},select:{assetId:true,sha256:true,mimeType:true,updatedAt:true}}),
 ]);
 if((row?.origin==="managed")!==!!(row&&intent)||row&&intent&&(row.sha256!==intent.sha256||row.mimeType!==intent.mimeType))return fail();
 if(row){if(!replacementMediaKind(row.mimeType))return fail();const {trashedAt,folderTrashId,origin:_,...asset}=row;return {asset:{...asset,updatedAt:asset.updatedAt.toISOString()},trashedAt,folderTrashId};}
 if(!intent||!supportsOriginalMediaReplacement(intent.mimeType))return fail();
 return {asset:{id:intent.assetId,sha256:intent.sha256,mimeType:intent.mimeType,updatedAt:intent.updatedAt.toISOString(),folderId:null,displayName:null,originalFileName:null,native:true},trashedAt:null,folderTrashId:null};
}
export async function readManagedReplacementSource(client:SourceReader,scope:ManagedBinaryScope,id:string):Promise<ManagedReplacementAsset>{
 return (await readManagedReplacementSourceState(client,scope,id)).asset;
}
const same=(a:ManagedReplacementAsset,b:ManagedReplacementAsset)=>a.native===b.native&&a.id===b.id&&a.sha256===b.sha256&&a.mimeType===b.mimeType&&a.folderId===b.folderId&&a.displayName===b.displayName&&a.updatedAt===b.updatedAt&&a.originalFileName===b.originalFileName;
/** Must run in the existing source writer's Serializable transaction, after
 * source CAS, manifest and pin checks. No storage mutation or billing. */
export async function promoteManagedImageOrganization(tx:Prisma.TransactionClient,scope:ManagedBinaryScope,promotion:ManagedImageReplacementPromotion,baseVersion:number):Promise<void>{
 await requireWritableMediaProject(tx,scope);
 const {source,replacement}=promotion;
 const state=await readManagedReplacementSourceState(tx,scope,source.id),old=state.asset,next=await readManagedReplacementAsset(tx,scope,replacement.id);
 if(!same(old,source)||!same(next,replacement)||source.id===replacement.id||source.mimeType!==replacement.mimeType)return fail();
 // Native upload journals are a separate authority until catalog migration.
 // A catalog-backed original has one lifecycle: promote the new original into
 // its library folder and retire the old original in the same source CAS.
 if(old.native)return;
 // A legacy linked original may already be individually in Trash. Preserve
 // that receipt; never revive an archived folder or move a folder trash group.
 if(state.folderTrashId)return fail();
 try{await promoteProjectLibraryReplacement(tx,scope,old,next,{visibility:"private",state:"ready",kind:{in:["image","video","file"]},trashedAt:null,folderTrashId:null},state.trashedAt??null,baseVersion);}
 catch(error){if(error instanceof Error&&error.name==="MediaHttpError")return fail();throw error;}
}
