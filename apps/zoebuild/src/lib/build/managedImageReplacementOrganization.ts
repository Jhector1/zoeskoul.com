import "server-only";
import type {Prisma,PrismaClient} from "@zoeskoul/db";
import {ManagedBinaryRevisionError,type ManagedBinaryScope} from "./managedBinaryRevision";
import type {ManagedImageReplacementPromotion,ManagedReplacementAsset} from "./managedImageReplacementPromotion";
import {organizeOwnedProjectFileInTransaction} from "./projectFileOrganization";
import {projectAssetDefaultName} from "./projectFileOrganizationContract";
import {requireWritableMediaProject} from "./prismaBuildMediaCatalog";

const fail=():never=>{throw new ManagedBinaryRevisionError("MANAGED_REPLACEMENT_ORGANIZATION_CHANGED");};
const select={id:true,sha256:true,mimeType:true,folderId:true,displayName:true,updatedAt:true,originalFileName:true} as const;
const where=(scope:ManagedBinaryScope,id:string)=>({...scope,id,kind:"image",visibility:"private",state:"ready",trashedAt:null});
type Reader=Pick<PrismaClient,"buildMediaAsset">;
export async function readManagedReplacementAsset(client:Reader,scope:ManagedBinaryScope,id:string):Promise<ManagedReplacementAsset>{
 const row=await client.buildMediaAsset.findFirst({where:where(scope,id),select});
 if(!row)return fail();
 return {...row,updatedAt:row.updatedAt.toISOString()};
}
const same=(a:ManagedReplacementAsset,b:ManagedReplacementAsset)=>a.id===b.id&&a.sha256===b.sha256&&a.mimeType===b.mimeType&&a.folderId===b.folderId&&a.displayName===b.displayName&&a.updatedAt===b.updatedAt&&a.originalFileName===b.originalFileName;
/** Must run in the existing source writer's Serializable transaction, after
 * source CAS, manifest and pin checks. No storage mutation or billing. */
export async function promoteManagedImageOrganization(tx:Prisma.TransactionClient,scope:ManagedBinaryScope,promotion:ManagedImageReplacementPromotion):Promise<void>{
 await requireWritableMediaProject(tx,scope);
 const {source,replacement}=promotion;
 const old=await readManagedReplacementAsset(tx,scope,source.id),next=await readManagedReplacementAsset(tx,scope,replacement.id);
 if(!same(old,source)||!same(next,replacement)||source.id===replacement.id||source.mimeType!==replacement.mimeType)return fail();
 // Preserve the original visible library name and folder. Both immutable
 // assets remain retained and metered; old bytes remain readable by pins.
 const expected={folderId:next.folderId,displayName:next.displayName};
 const destination={folderId:old.folderId,displayName:old.displayName??projectAssetDefaultName(old)};
 await organizeOwnedProjectFileInTransaction(tx,scope,{action:"organizeAsset",assetId:next.id,expected,next:destination});
 await organizeOwnedProjectFileInTransaction(tx,scope,{action:"trashAsset",assetId:old.id,expected:{folderId:old.folderId,displayName:old.displayName}});
}
