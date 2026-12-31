import "server-only";
import {createHash} from "node:crypto";
import type {Prisma,PrismaClient} from "@zoeskoul/db";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {requireWritableMediaProject} from "./prismaBuildMediaCatalog";
import {readManagedBinaryRevisionInTransaction} from "./readManagedBinaryRevisionInTransaction";
import {managedSourceAssetIdentity} from "./managedSourceAssetLinks";
import {isZoeOperationUuid} from "./aiBillingOperationIdentity";
import {assertProjectFileActor,type QuickSupportActor} from "./quickSupport";
import {catalogSourceLifecycle,type CatalogSourceAuthority} from "./catalogSourceLifecycle";
import {MediaHttpError} from "./privateMediaTransport";
import {parseFileOrganizationCommand} from "./projectFileOrganizationContract";
import {applyOrganizationCommand,type OrganizationScope} from "@zoeskoul/platform-server/storage/folders";
export {listOwnedProjectFolders,requireOwnedProjectFolder,listOwnedTrashedProjectFolders,readOwnedFileOrganization,type OrganizationScope} from "@zoeskoul/platform-server/storage/folders";
const conflict=()=>new MediaHttpError(409,"BUILD_PROJECT_FILE_CONFLICT");
const invalid=()=>new MediaHttpError(400,"BUILD_PROJECT_FILE_INVALID");
/** Shared owner-scoped catalog command. No R2 operation, funding, or immutable
 * catalog field changes. Linked trash/restore also writes an immutable source revision. Manual and agent operations share this implementation. */
export const FILE_ORGANIZATION_PROVIDER="zoebuild-file-organization-v1";
export async function organizeOwnedProjectFile(scope:OrganizationScope,value:unknown,client:PrismaClient=prisma,operationId?:string,supportActor?:QuickSupportActor){
 const command=parseFileOrganizationCommand(value);
 if(!command||operationId!==undefined&&!isZoeOperationUuid(operationId))throw invalid();
 const {action}=command;
 const id=operationId&&"files:"+createHash("sha256").update(JSON.stringify([scope.ownerId,scope.buildProjectId,operationId])).digest("hex");
 const digest=createHash("sha256").update(JSON.stringify([supportActor?.userId,command])).digest("hex");
 type Result=Awaited<ReturnType<typeof organizeOwnedProjectFileInTransaction>>;
 const run=(reconcileOnly:boolean)=>client.$transaction(async tx=>{
  if(supportActor)await assertProjectFileActor(tx,scope.ownerId,supportActor);
  if(id){
   await requireWritableMediaProject(tx,scope);
   const prior=await tx.buildRun.findUnique({where:{id},select:{provider:true,buildProjectId:true,status:true,meta:true}});
   if(prior){
    const m=prior.meta;
    if(prior.provider!==FILE_ORGANIZATION_PROVIDER||prior.buildProjectId!==scope.buildProjectId||prior.status!=="succeeded"||
       !m||typeof m!=="object"||Array.isArray(m)||m.digest!==digest||!m.result||typeof m.result!=="object"||Array.isArray(m.result)||m.result.action!==action)throw conflict();
    return m.result as Result;
   }
  }
  if(reconcileOnly)throw conflict();
  const result=await organizeOwnedProjectFileInTransaction(tx,scope,command,{supportActor});
  if(id)await tx.buildRun.create({data:{id,buildProjectId:scope.buildProjectId,provider:FILE_ORGANIZATION_PROVIDER,operation:"build",status:"succeeded",completedAt:new Date(),
    sourceVersion:"sourceVersion" in result?result.sourceVersion:null,meta:{digest,result}}});
  return result;
 },{isolationLevel:"Serializable",...(action==="trashSelection"||action==="restoreSelection"||action==="trashAsset"||action==="restoreAsset"||action==="restoreFolder"?{timeout:15000}:{})});
 try{return await run(false);}
 catch(error){
  // A concurrent delivery can win the receipt insert or the head CAS.
  // Re-read the winner in a new snapshot without reapplying against a new head.
  if(!error||typeof error!=="object"||!("code" in error)||(error.code!=="P2034"&&error.code!=="P2002"))throw error;
  if(!id)throw conflict();
  return run(true);
 }
}

/** The same metadata operation inside an already authorized serializable transaction. */
export async function organizeOwnedProjectFileInTransaction(tx:Prisma.TransactionClient,scope:OrganizationScope,value:unknown,authority:CatalogSourceAuthority={}){
 const command=parseFileOrganizationCommand(value);if(!command)throw invalid();
  await requireWritableMediaProject(tx,scope);
  const lifecycle={...catalogSourceLifecycle(tx,scope,authority),async assertUnlinked(source:string,replacement:string){
   const head=await readManagedBinaryRevisionInTransaction(tx,{scope});
   if(!head)throw conflict();
   if(head.kind==="managed"&&head.revision.bindings.some(binding=>{
    const {assetId}=managedSourceAssetIdentity(binding);
    return assetId===source||assetId===replacement;
   }))throw new MediaHttpError(409,"BUILD_PROJECT_FILE_SOURCE_LINKED");
  }};
  const finish=async<T extends object>(result:T):Promise<T&{sourceVersion?:number}>=>{const sourceVersion=await lifecycle.finish();return sourceVersion===undefined?result:{...result,sourceVersion};};
  if(command.action==="restoreSelection"){
   const folderIds:string[]=[],assetIds:string[]=[];
   for(const item of command.items){
    await applyOrganizationCommand(tx,scope,item,lifecycle);
    if(item.action==="restoreFolder")folderIds.push(item.expected.id);else assetIds.push(item.assetId);
   }
   return finish({action:command.action,folderIds,assetIds,trashedAt:null} as const);
  }
  return finish(await applyOrganizationCommand(tx,scope,command,lifecycle));
}
