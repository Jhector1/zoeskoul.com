import "server-only";
import type {Prisma,PrismaClient} from "@zoeskoul/db";
import {ManagedBinaryRevisionError,type ManagedBinaryScope} from "./managedBinaryRevision";
import type {ManagedImageReplacementPromotion,ManagedReplacementAsset} from "./managedImageReplacementPromotion";
import {organizeOwnedProjectFileInTransaction} from "./projectFileOrganization";
import {projectAssetDefaultName} from "./projectFileOrganizationContract";
import {replacementMediaKind,supportsOriginalMediaReplacement} from "./managedImageReplacementCommand";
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
export async function readManagedReplacementSource(client:SourceReader,scope:ManagedBinaryScope,id:string):Promise<ManagedReplacementAsset>{
 const [row,intent]=await Promise.all([
  findLibraryMedia(client,scope,id),
  client.buildManagedBinaryUploadIntent.findFirst({where:{...scope,assetId:id,state:"committed"},select:{assetId:true,sha256:true,mimeType:true,updatedAt:true}}),
 ]);
 if(row&&intent)return fail();
 if(row){if(!replacementMediaKind(row.mimeType))return fail();return {...row,updatedAt:row.updatedAt.toISOString()};}
 if(!intent||!supportsOriginalMediaReplacement(intent.mimeType))return fail();
 return {id:intent.assetId,sha256:intent.sha256,mimeType:intent.mimeType,updatedAt:intent.updatedAt.toISOString(),folderId:null,displayName:null,originalFileName:null,native:true};
}
const same=(a:ManagedReplacementAsset,b:ManagedReplacementAsset)=>a.native===b.native&&a.id===b.id&&a.sha256===b.sha256&&a.mimeType===b.mimeType&&a.folderId===b.folderId&&a.displayName===b.displayName&&a.updatedAt===b.updatedAt&&a.originalFileName===b.originalFileName;
/** Must run in the existing source writer's Serializable transaction, after
 * source CAS, manifest and pin checks. No storage mutation or billing. */
export async function promoteManagedImageOrganization(tx:Prisma.TransactionClient,scope:ManagedBinaryScope,promotion:ManagedImageReplacementPromotion):Promise<void>{
 await requireWritableMediaProject(tx,scope);
 const {source,replacement}=promotion;
 const old=source.native?await readManagedReplacementSource(tx,scope,source.id):await readManagedReplacementAsset(tx,scope,source.id),next=await readManagedReplacementAsset(tx,scope,replacement.id);
 if(!same(old,source)||!same(next,replacement)||source.id===replacement.id||source.mimeType!==replacement.mimeType)return fail();
 // A native intent has no library row. The manifest retains its old bytes;
 // the replacement library original is already visible and metered.
 if(old.native)return;
 // Preserve the original visible library name and folder. Both immutable
 // assets remain retained and metered; old bytes remain readable by pins.
 const expected={folderId:next.folderId,displayName:next.displayName};
 const destination={folderId:old.folderId,displayName:old.displayName??projectAssetDefaultName(old)};
 await organizeOwnedProjectFileInTransaction(tx,scope,{action:"organizeAsset",assetId:next.id,expected,next:destination});
 await organizeOwnedProjectFileInTransaction(tx,scope,{action:"trashAsset",assetId:old.id,expected:{folderId:old.folderId,displayName:old.displayName}});
}
