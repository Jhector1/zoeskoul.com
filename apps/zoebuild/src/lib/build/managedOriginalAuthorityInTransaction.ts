import "server-only";
import type {Prisma} from "@zoeskoul/db";
import {ManagedBinaryRevisionError,type ManagedBinaryRevision} from "./managedBinaryRevision";
import {assertManagedOriginalBindings} from "./managedBinaryPrismaPolicy";
import {lockProjectMediaReferences} from "./lockProjectMediaReferences";

/** Same transaction-level original authority on source commit and historical
 * read. The immutable manifest remains the retention reference; we do not
 * insert a second upload intent or reserve bytes for a library original.
 * The project row fence is shared with ownedOriginalPurge, which checks all
 * historical manifests before starting a purge and bumps this row on admission.
 * Commit callers MUST use Serializable; reads use a consistent snapshot. */
export async function readManagedOriginalAuthorityInTransaction(tx:Prisma.TransactionClient,
  revision:ManagedBinaryRevision,mode:"read"|"commit",allowLibraryOriginals:boolean){
  const scope={ownerId:revision.ownerId,buildProjectId:revision.buildProjectId};
  const bindings=revision.bindings.filter(b=>!b.variant);
  const ids=[...new Set(bindings.map(b=>b.assetId))];
  if(!ids.length)return {newIds:[],nativeIds:[],libraryIds:[],missingCatalogIds:undefined};
  const intents=await tx.buildManagedBinaryUploadIntent.findMany({where:{...scope,assetId:{in:ids}}});
  const originals=await tx.buildMediaAsset.findMany({where:{...scope,id:{in:ids}},select:{
    id:true,origin:true,ownerId:true,buildProjectId:true,objectKey:true,sha256:true,mimeType:true,byteLength:true,visibility:true,state:true,
  }});
  const authority=assertManagedOriginalBindings({scope,sourceVersion:revision.sourceVersion,mode,bindings,intents,originals,allowLibraryOriginals});
  if(mode==="commit"&&authority.libraryIds.length){
    // A purge admitted since our serializable snapshot changed BuildProject;
    // PostgreSQL rejects the stale row lock. Otherwise the lock prevents a
    // purge from passing its manifest check until this commit is visible.
    if(!await lockProjectMediaReferences(tx,scope))throw new ManagedBinaryRevisionError("MANAGED_DB_ORIGINAL_AUTHORITY_INVALID");
  }
  const projected=new Set(originals.filter(row=>row.origin==="managed").map(row=>row.id));
  const missing=authority.nativeIds.filter(id=>!projected.has(id));
  return {...authority,...(missing.length?{missingCatalogIds:missing}:{})};
}
