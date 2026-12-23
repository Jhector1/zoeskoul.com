import "server-only";
import {createHash} from "node:crypto";
import type {Prisma,PrismaClient} from "@zoeskoul/db";
import {lockZoeAgentCommitExecution,ZoeAgentExecutionError,type ZoeAgentCommitExecutionScope} from "./zoeAgentExecution";
import {organizeOwnedProjectFileInTransaction,type OrganizationScope} from "./projectFileOrganization";
import {requireWritableMediaProject} from "./prismaBuildMediaCatalog";
import {missingProjectFile as missing,resolveOwnedProjectFileFolder as resolveFolder,resolveOwnedProjectFile,resolveOwnedTrashedProjectFileFolder} from "./projectFileSelection";
import {PROJECT_FILE_ORGANIZATION_SELECTION_LIMIT,projectFilePathParts as segments,escapeProjectFileLabel as safe,type ProjectFileFolder,type FileOrganization,type ProjectFileRestoreCommand,parseFileOrganizationCommand} from "./projectFileOrganizationContract";
import {MediaHttpError} from "./privateMediaTransport";
import {replacementMediaKind} from "./managedImageReplacementCommand";
import {SOURCE_IMAGE_PATH_PREFIX,type ExplicitProjectFileCommand} from "./zoeProjectFileCommandContract";
/** Resolve and mutate within the same Serializable transaction. Exact names only;
 * duplicates require a qualified path, never a guessed target. */
export async function applyExplicitProjectFileCommand(tx:Prisma.TransactionClient,scope:OrganizationScope,command:ExplicitProjectFileCommand):Promise<string>{
 await requireWritableMediaProject(tx,scope);
 if(command.action==="restoreSelection"){
  if(command.items.length<1||command.items.length>PROJECT_FILE_ORGANIZATION_SELECTION_LIMIT)throw new MediaHttpError(400,"BUILD_PROJECT_FILE_INVALID");
  const items:ProjectFileRestoreCommand[]=[];
  for(const item of command.items){
   if(item.kind==="folder")items.push({action:"restoreFolder",...await resolveOwnedTrashedProjectFileFolder(tx,scope,item.path)});
   else{
    const asset=await resolveOwnedProjectFile(tx,scope,item.path,true);if(!asset.trashedAt)throw missing();
    items.push({action:"restoreAsset",assetId:asset.id,expected:{folderId:asset.folderId,displayName:asset.displayName},trashedAt:asset.trashedAt.toISOString()});
   }
  }
  const restore=parseFileOrganizationCommand({action:"restoreSelection",items});
  if(!restore)throw new MediaHttpError(400,"BUILD_PROJECT_FILE_INVALID");
  await organizeOwnedProjectFileInTransaction(tx,scope,restore);
  return `Restored ${items.length} selected items and any retained folder trash groups.`;
 }
 if(command.action==="moveSelection"||command.action==="trashSelection"){
  if(command.items.length<1||command.items.length>PROJECT_FILE_ORGANIZATION_SELECTION_LIMIT)throw new MediaHttpError(400,"BUILD_PROJECT_FILE_INVALID");
  const folders:ProjectFileFolder[]=[],assets:{assetId:string;expected:FileOrganization}[]=[];
  for(const item of command.items){
   if(item.kind==="folder"){
    const folder=await resolveFolder(tx,scope,item.path);if(!folder)throw missing();folders.push(folder);
   }else{
    const asset=await resolveOwnedProjectFile(tx,scope,item.path);
    assets.push({assetId:asset.id,expected:{folderId:asset.folderId,displayName:asset.displayName}});
   }
  }
  if(command.action==="moveSelection"){
   const destination=await resolveFolder(tx,scope,command.folder);
   await organizeOwnedProjectFileInTransaction(tx,scope,{action:"moveSelection",parentId:destination?.id??"",folders,assets});
   return `Moved ${assets.length} files and ${folders.length} folders to ${safe(command.folder)}.`;
  }
  await organizeOwnedProjectFileInTransaction(tx,scope,{action:"trashSelection",folders,assets});
  return `Moved ${assets.length} files and ${folders.length} folders and their contents to Trash. Existing application references are preserved.`;
 }
 if(command.action==="replaceImage"||command.action==="replaceVideo"||command.action==="replaceFile")throw new MediaHttpError(409,"MANAGED_REPLACEMENT_DURABLE_ADMISSION_REQUIRED");
 if(command.action==="replaceLibraryImage"||command.action==="replaceLibraryAsset"){
  const source=await resolveOwnedProjectFile(tx,scope,command.path);
  const replacement=await resolveOwnedProjectFile(tx,scope,command.replacementPath);
  // Exact same command and guards as the manual Files replacement popup.
  await organizeOwnedProjectFileInTransaction(tx,scope,{action:command.action,sourceAssetId:source.id,replacementAssetId:replacement.id,
   sourceExpected:{folderId:source.folderId,displayName:source.displayName},replacementExpected:{folderId:replacement.folderId,displayName:replacement.displayName}});
  return `Replaced private file ${safe(command.path)} with ${safe(command.replacementPath)}. Previous file moved to Trash.`;
 }
 if(command.action==="createFolder"){
  const path=segments(command.path),name=path.pop()!;
  const parent=path.length?await resolveFolder(tx,scope,path.join("/")):null;
  await organizeOwnedProjectFileInTransaction(tx,scope,{action:"createFolder",parentId:parent?.id??"",name});
  return `Folder available: ${safe(command.path)}.`;
 }
 if(command.action==="renameFolder"||command.action==="deleteEmptyFolder"){
  const expected=await resolveFolder(tx,scope,command.path);if(!expected)throw missing();
  await organizeOwnedProjectFileInTransaction(tx,scope,command.action==="renameFolder"?{action:"renameFolder",expected,name:command.name}:{action:"deleteEmptyFolder",expected});
  return command.action==="renameFolder"?`Renamed folder ${safe(command.path)} to ${safe(command.name)}.`:`Removed empty folder ${safe(command.path)}.`;
 }
 if(command.action==="moveFolder"||command.action==="trashFolder"){
  const expected=await resolveFolder(tx,scope,command.path);if(!expected)throw missing();
  if(command.action==="moveFolder"){
   const destination=await resolveFolder(tx,scope,command.folder);
   await organizeOwnedProjectFileInTransaction(tx,scope,{action:"moveSelection",parentId:destination?.id??"",folders:[expected],assets:[]});
   return `Moved folder ${safe(command.path)} to ${safe(command.folder)}.`;
  }
  await organizeOwnedProjectFileInTransaction(tx,scope,{action:"trashSelection",folders:[expected],assets:[]});
  return `Moved folder ${safe(command.path)} and its contents to Trash. Existing application references are preserved.`;
 }
 if(command.action==="restoreFolder"){
  const retained=await resolveOwnedTrashedProjectFileFolder(tx,scope,command.path);
  await organizeOwnedProjectFileInTransaction(tx,scope,{action:"restoreFolder",...retained});
  return `Restored folder ${safe(command.path)} and its retained trash group.`;
 }
 const asset=await resolveOwnedProjectFile(tx,scope,command.path,command.action==="restoreAsset");
 const expected={folderId:asset.folderId,displayName:asset.displayName};
 if(command.action==="renameAsset"){
  await organizeOwnedProjectFileInTransaction(tx,scope,{action:"organizeAsset",assetId:asset.id,expected,next:{...expected,displayName:command.name}});
  return `Renamed ${safe(command.path)} to ${safe(command.name)}.`;
 }
 if(command.action==="moveAsset"){
  const folder=await resolveFolder(tx,scope,command.folder);
  await organizeOwnedProjectFileInTransaction(tx,scope,{action:"organizeAsset",assetId:asset.id,expected,next:{...expected,folderId:folder?.id??null}});
  return `Moved ${safe(command.path)} to ${safe(command.folder)}.`;
 }
 if(command.action==="restoreAsset"){
  if(!asset.trashedAt)throw missing();
  await organizeOwnedProjectFileInTransaction(tx,scope,{action:"restoreAsset",assetId:asset.id,expected,trashedAt:asset.trashedAt.toISOString()});
  return `Restored ${safe(command.path)} from Trash.`;
 }
 await organizeOwnedProjectFileInTransaction(tx,scope,{action:"trashAsset",assetId:asset.id,expected});
 return `Moved ${safe(command.path)} to Trash. The retained bytes and existing application references are preserved. You can restore the file in Manage → Files.`;
}

/** Bind a successful command to the original logical execution journal, not a
 * worker epoch or a mutable chat row. No external IO occurs in this transaction.
 * A retry reads the immutable receipt before resolving any filenames again. */
export async function commitDurableProjectFileCommand(client:PrismaClient,scope:ZoeAgentCommitExecutionScope,rootId:string,command:ExplicitProjectFileCommand,checkOwnership:()=>Promise<void>):Promise<string>{
 const digest=createHash("sha256").update(JSON.stringify(command)).digest("hex");
 await checkOwnership();
 return client.$transaction(async tx=>{
  await lockZoeAgentCommitExecution(tx,scope);
  const root=await tx.buildRun.findUnique({where:{id:rootId},select:{buildProjectId:true,operation:true,meta:true}});
  const meta=root?.meta;
  if(root?.buildProjectId!==scope.buildProjectId||root.operation!=="ai_edit"||!meta||typeof meta!=="object"||Array.isArray(meta)||meta.kind!=="zoe-agent-execution-v1"||meta.userId!==scope.ownerId||meta.operationId!==scope.operationId||meta.sourceVersion!==scope.baseVersion||meta.recoveryRoot!==rootId)throw new ZoeAgentExecutionError("AGENT_EXECUTION_SCOPE_CHANGED");
  if(Object.hasOwn(meta,"fileCommandReceipt")){
   const receipt=meta.fileCommandReceipt;
   if(!receipt||typeof receipt!=="object"||Array.isArray(receipt)||receipt.digest!==digest||typeof receipt.text!=="string"||!receipt.text||receipt.text.length>4000)throw new ZoeAgentExecutionError("AGENT_EXECUTION_SCOPE_CHANGED");
   return receipt.text;
  }
  const organizationScope={ownerId:scope.ownerId,buildProjectId:scope.buildProjectId};
  let text:string;
  if(command.action==="replaceImage"||command.action==="replaceVideo"||command.action==="replaceFile"){
   if(process.env.ZOEBUILD_MANAGED_REPLACEMENT!=="1")throw new MediaHttpError(503,"MANAGED_REPLACEMENT_NOT_ACTIVATED");
   await requireWritableMediaProject(tx,organizationScope);
   const {admitOwnedImageReplacementInTransaction,resolveManagedReplacementSourceId}=await import("./managedImageReplacementJournal");
   const replacement=await resolveOwnedProjectFile(tx,organizationScope,command.replacementPath);
   if(replacementMediaKind(replacement.mimeType)!==(command.action==="replaceFile"?"file":command.action==="replaceVideo"?"video":"image"))throw new MediaHttpError(409,"MANAGED_REPLACEMENT_PROMOTION_ASSET_CHANGED");
   // Same logical agent execution always produces the same durable command ID.
   const h=createHash("sha256").update(JSON.stringify(["image-replacement-v1",scope.ownerId,scope.buildProjectId,rootId,digest])).digest("hex");
   const operationId=`${h.slice(0,8)}-${h.slice(8,12)}-4${h.slice(13,16)}-8${h.slice(17,20)}-${h.slice(20,32)}`;
   try{
    const sourceAssetId=command.path.startsWith(SOURCE_IMAGE_PATH_PREFIX)?await resolveManagedReplacementSourceId(tx,organizationScope,{path:command.path.slice(SOURCE_IMAGE_PATH_PREFIX.length),baseVersion:scope.baseVersion}):(await resolveOwnedProjectFile(tx,organizationScope,command.path)).id;
    await admitOwnedImageReplacementInTransaction(tx,organizationScope,{operationId,baseVersion:scope.baseVersion,sourceAssetId,replacementAssetId:replacement.id});
   }
   catch(error){const {ManagedBinaryRevisionError}=await import("./managedBinaryRevision");if(error instanceof ManagedBinaryRevisionError)throw new MediaHttpError(409,error.code);throw error;}
   text=`Replacement queued: ${safe(command.path)} with ${safe(command.replacementPath)}. The worker will verify it before saving a new source version. Check replacement activity in Code. Existing saved and published versions are unchanged by admission.`;
  }else text=await applyExplicitProjectFileCommand(tx,organizationScope,command)+"\n\nApplication source and AI credits are unchanged.";
  if(text.length>4000)throw new Error("FILE_COMMAND_RECEIPT_INVALID");
  const changed=await tx.$executeRaw`UPDATE "BuildRun" SET meta=meta||${JSON.stringify({fileCommandReceipt:{digest,text}})}::jsonb,"updatedAt"=clock_timestamp() AT TIME ZONE 'UTC' WHERE id=${rootId} AND "buildProjectId"=${scope.buildProjectId} AND NOT (meta ? 'fileCommandReceipt')`;
  if(changed!==1)throw new ZoeAgentExecutionError("AGENT_EXECUTION_SCOPE_CHANGED");
  await checkOwnership();
  return text;
 },{isolationLevel:"Serializable",...((command.action==="trashFolder"||command.action==="trashSelection"||command.action==="restoreSelection")?{timeout:15000}:{})});
}
