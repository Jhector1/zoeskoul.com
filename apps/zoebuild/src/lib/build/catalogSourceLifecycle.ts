import {resolveVerificationPolicy} from "./operationVerificationPolicy";
import "server-only";
import {tryLockZoeGenerationInTransaction} from "@zoeskoul/db/zoe-generation-ownership";
import type {ZoeAgentCommitExecutionScope} from "./zoeAgentExecution";
import type {QuickSupportActor} from "./quickSupport";
import type {Prisma} from "@zoeskoul/db";
import {ManagedBinaryRevisionError,type ManagedBinaryScope} from "./managedBinaryRevision";
import {managedSourceAssetIdentity} from "./managedSourceAssetLinks";
import {readManagedBinaryRevisionInTransaction} from "./readManagedBinaryRevisionInTransaction";
import {commitManagedBinaryRevisionInTransaction} from "./prismaManagedBinaryPort";
import {planCatalogSourceLifecycle} from "./catalogSourceLifecyclePlan";
import {MediaHttpError} from "./privateMediaTransport";

const conflict=()=>new MediaHttpError(409,"BUILD_PROJECT_FILE_CONFLICT");
/** A request-local collector. All catalog writes, restore receipts and one
 * source CAS use the SAME caller-owned Serializable transaction. No R2 I/O. */
export type CatalogSourceAuthority=Readonly<{execution?:ZoeAgentCommitExecutionScope;supportActor?:QuickSupportActor}>;
export function catalogSourceLifecycle(tx:Prisma.TransactionClient,scope:ManagedBinaryScope,authority:CatalogSourceAuthority={}){
 let headPromise:ReturnType<typeof readManagedBinaryRevisionInTransaction>|undefined;
 const readHead=()=>headPromise??=readManagedBinaryRevisionInTransaction(tx,{scope});
 const trashIds=new Set<string>();
 const restores=new Map<string,number>();
 return {
  async trash(where:Prisma.BuildMediaAssetWhereInput,data:{trashedAt:Date;folderTrashId?:string}){
   const head=await readHead();if(!head)throw conflict();
   const ids=head.kind==="managed"?[...new Set(head.revision.bindings.map(b=>managedSourceAssetIdentity(b).assetId))]:[];
   // Query the actual affected catalog rows, not the client selection or an
   // R2 listing. Folder operations may encompass arbitrarily many unlinked files.
   const linked=ids.length?await tx.buildMediaAsset.findMany({where:{AND:[where,{id:{in:ids}}]},select:{id:true,sourceTrashVersion:true}}):[];
   if(linked.some(row=>row.sourceTrashVersion!==null||trashIds.has(row.id)))throw conflict();
   const changed=await tx.buildMediaAsset.updateMany({where,data});
   if(linked.length){
    if(head.kind!=="managed"||changed.count<linked.length)throw conflict();
    const marked=await tx.buildMediaAsset.updateMany({where:{...scope,id:{in:linked.map(row=>row.id)},trashedAt:data.trashedAt,sourceTrashVersion:null},data:{sourceTrashVersion:head.revision.sourceVersion}});
    if(marked.count!==linked.length)throw conflict();
    for(const row of linked)trashIds.add(row.id);
   }
   return changed;
  },
  async restore(where:Prisma.BuildMediaAssetWhereInput,data:{trashedAt:null;folderTrashId?:null;displayName?:string}){
   const rows=await tx.buildMediaAsset.findMany({where:{AND:[where,{sourceTrashVersion:{not:null}}]},select:{id:true,sourceTrashVersion:true}});
   for(const row of rows){if(row.sourceTrashVersion===null||restores.has(row.id)||trashIds.has(row.id))throw conflict();restores.set(row.id,row.sourceTrashVersion);}
   const changed=await tx.buildMediaAsset.updateMany({where,data:rows.length?{...data,sourceTrashVersion:null}:data});
   if(changed.count<rows.length)throw conflict();
   return changed;
  },
  async finish():Promise<number|undefined>{
   const policy=resolveVerificationPolicy({boundary:"catalog",removed:trashIds,restored:restores});
   if(policy.kind==="catalog")return;
   if(policy.kind!=="linked-revision")throw conflict();
   const head=await readHead();if(!head||head.kind!=="managed")throw conflict();
   const {execution}=authority;
   if(execution){
    if(execution.ownerId!==scope.ownerId||execution.buildProjectId!==scope.buildProjectId||execution.baseVersion!==head.revision.sourceVersion)throw conflict();
    const {lockZoeAgentCommitExecution}=await import("./zoeAgentExecution");
    await lockZoeAgentCommitExecution(tx,execution);
   }
   // A lost worker can leave a recoverable row even after its session lock
   // disappears. Only the exact locked execution may pass its own fence.
   const busy=await tx.buildRun.count({where:{buildProjectId:scope.buildProjectId,status:{in:["queued","running"]},...(execution?{id:{not:execution.executionId}}:{})}});
   if(busy||(!execution&&!await tryLockZoeGenerationInTransaction(tx,scope.buildProjectId)))throw new MediaHttpError(409,"BUILD_PROJECT_FILE_SOURCE_BUSY");
   const historical=new Map<number,Awaited<ReturnType<typeof readManagedBinaryRevisionInTransaction>>>();
   const records=[];
   for(const [assetId,sourceVersion] of restores){
    if(!historical.has(sourceVersion))historical.set(sourceVersion,await readManagedBinaryRevisionInTransaction(tx,{scope,sourceVersion}));
    const record=historical.get(sourceVersion);if(!record||record.kind!=="managed")throw conflict();
    const nextVersion=sourceVersion+1;
    if(!historical.has(nextVersion))historical.set(nextVersion,nextVersion===head.revision.sourceVersion?head:await readManagedBinaryRevisionInTransaction(tx,{scope,sourceVersion:nextVersion}));
    const next=historical.get(nextVersion);
    if(!next||next.kind!=="managed")throw conflict();
    const promotion=next.replacement?.sourceAssetId===assetId?{record:next,replacementAssetId:next.replacement.replacementAssetId}:undefined;
    records.push({assetId,record,promotion});
   }
   let prepared:ReturnType<typeof planCatalogSourceLifecycle>;
   try{prepared=planCatalogSourceLifecycle(scope,head,trashIds,records);}
   catch(error){if(error instanceof ManagedBinaryRevisionError||error instanceof Error&&error.name==="BuildWorkspaceMutationError")throw conflict();throw error;}
   const committed=await commitManagedBinaryRevisionInTransaction(tx,prepared,{general:true,allowCatalogVariants:true,supportActor:authority.supportActor});
   if(committed.kind!=="committed"||committed.sourceVersion!==prepared.sourceVersion)throw conflict();
   return committed.sourceVersion;
  },
 };
}
