import "server-only";
import type {Prisma} from "@zoeskoul/db";
import {ManagedBinaryRevisionError,type ManagedBinaryRevision} from "./managedBinaryRevision";
import {replacementMediaKind} from "./managedImageReplacementCommand";
import {isProjectAssetNameForMime,projectAssetDefaultName} from "./projectFileOrganizationContract";

/** Called only with native IDs established by the intent + immutable manifest
 * authority. This is organization metadata, never another original or hold.
 * A later source rename cannot overwrite an owner's Files organization. */
export async function registerManagedCatalogEntries(tx:Prisma.TransactionClient,revision:ManagedBinaryRevision,ids:readonly string[]){
 const missing=new Set(ids);
 if(!missing.size)return;
 const rows:Prisma.BuildMediaAssetCreateManyInput[]=[];
 for(const b of revision.bindings){
   if(b.variant||!missing.delete(b.assetId))continue;
   const kind=replacementMediaKind(b.mimeType);
   if(!kind)throw new ManagedBinaryRevisionError("MANAGED_BINARY_METADATA_INVALID");
   const name=b.path.split("/").at(-1);
   const displayName=isProjectAssetNameForMime(name,b.mimeType)?name:projectAssetDefaultName({id:b.assetId,mimeType:b.mimeType});
   rows.push({id:b.assetId,buildProjectId:b.buildProjectId,ownerId:b.ownerId,objectKey:b.objectKey,
     mimeType:b.mimeType,sha256:b.sha256,byteLength:BigInt(b.byteLength),displayName,kind,
     originalFileName:kind==="image"?null:displayName,origin:"managed",visibility:"private",state:"ready"});
 }
 if(missing.size)throw new ManagedBinaryRevisionError("MANAGED_DB_ASSET_INTENT_UNVERIFIED");
 const result=await tx.buildMediaAsset.createMany({data:rows,skipDuplicates:true});
 if(result.count!==rows.length)throw new ManagedBinaryRevisionError("MANAGED_DB_ORIGINAL_AUTHORITY_AMBIGUOUS");
}
