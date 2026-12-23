import "server-only";
import {randomUUID} from "node:crypto";
import type {Prisma,PrismaClient} from "@zoeskoul/db";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {requireWritableMediaProject} from "./prismaBuildMediaCatalog";
import {MediaHttpError} from "./privateMediaTransport";
import {parseFileOrganizationCommand,isProjectAssetNameForMime,isProjectFolderParent,isProjectFolderId,projectLibraryReplacementName,type FileOrganization,type FileOrganizationCommand} from "./projectFileOrganizationContract";
export type OrganizationScope=Readonly<{ownerId:string;buildProjectId:string}>;
const folderSelect={id:true,parentId:true,name:true} as const;
const assetSelect={id:true,folderId:true,displayName:true,mimeType:true} as const;
const scopeWhere=(scope:OrganizationScope)=>({ownerId:scope.ownerId,buildProjectId:scope.buildProjectId});
const readyWhere=(scope:OrganizationScope)=>({...scopeWhere(scope),visibility:"private",state:"ready",kind:{in:["image","video","file"]}});
const notFound=()=>new MediaHttpError(404,"BUILD_PROJECT_FILE_NOT_FOUND");
const conflict=()=>new MediaHttpError(409,"BUILD_PROJECT_FILE_CONFLICT");
const invalid=()=>new MediaHttpError(400,"BUILD_PROJECT_FILE_INVALID");
const same=(a:FileOrganization,b:FileOrganization)=>a.folderId===b.folderId&&a.displayName===b.displayName;

/** Shared owner-scoped metadata command. No R2 operation, funding, source revision, or
 * immutable catalog field changes. Manual and agent operations share this implementation. */
export async function organizeOwnedProjectFile(scope:OrganizationScope,value:unknown,client:PrismaClient=prisma){
 const action=parseFileOrganizationCommand(value)?.action;
 return client.$transaction(tx=>organizeOwnedProjectFileInTransaction(tx,scope,value),{isolationLevel:"Serializable",...(action==="trashSelection"||action==="restoreSelection"?{timeout:15000}:{})});
}

/** The same metadata operation inside an already authorized serializable transaction. */
export async function organizeOwnedProjectFileInTransaction(tx:Prisma.TransactionClient,scope:OrganizationScope,value:unknown){
 const command=parseFileOrganizationCommand(value);if(!command)throw invalid();
  await requireWritableMediaProject(tx,scope);
  if(command.action==="restoreSelection"){
   const folderIds:string[]=[],assetIds:string[]=[];
   for(const item of command.items){
    await applyOrganizationCommand(tx,scope,item);
    if(item.action==="restoreFolder")folderIds.push(item.expected.id);else assetIds.push(item.assetId);
   }
   return {action:command.action,folderIds,assetIds,trashedAt:null} as const;
  }
  return applyOrganizationCommand(tx,scope,command);
}

/** Single-operation implementation, also used by atomic selection restoration. */
async function applyOrganizationCommand(tx:Prisma.TransactionClient,scope:OrganizationScope,command:Exclude<FileOrganizationCommand,{action:"restoreSelection"}>){
  const where=scopeWhere(scope);
  const activeFolderWhere={...where,trashRootId:null};
  const folderExists=async(id:string)=>!!await tx.buildProjectFileFolder.findFirst({where:{...activeFolderWhere,id},select:{id:true}});
  if(command.action==="replaceLibraryImage"||command.action==="replaceLibraryAsset"){
   // Library-only replacement: immutable bytes, source manifests and all pins
   // are untouched. Both changes share the existing Serializable transaction.
   const activeImages={...scopeWhere(scope),visibility:"private",state:"ready",kind:command.action==="replaceLibraryImage"?"image":{in:["image","video","file"]},trashedAt:null,folderTrashId:null};
   const source=await tx.buildMediaAsset.findFirst({where:{...activeImages,id:command.sourceAssetId},select:{...assetSelect,originalFileName:true}});
   const replacement=await tx.buildMediaAsset.findFirst({where:{...activeImages,id:command.replacementAssetId},select:assetSelect});
   if(!source||!replacement)throw notFound();
   if(command.action==="replaceLibraryAsset"&&source.mimeType!==replacement.mimeType)throw invalid();
   if(!same(source,command.sourceExpected)||!same(replacement,command.replacementExpected)||source.folderId!==replacement.folderId)throw conflict();
   if(source.folderId!==null&&!await folderExists(source.folderId))throw notFound();
   let displayName:string;try{displayName=projectLibraryReplacementName(source,replacement);}catch{throw invalid();}
   const organization={folderId:source.folderId,displayName};
   // Do not introduce a second active file with the same visible name.
   if(await tx.buildMediaAsset.findFirst({where:{...readyWhere(scope),folderId:source.folderId,trashedAt:null,id:{notIn:[source.id,replacement.id]},OR:[{displayName},{displayName:null,originalFileName:displayName}]},select:{id:true}}))throw conflict();
   const stamp=new Date();
   if((await tx.buildMediaAsset.updateMany({where:{...activeImages,id:replacement.id,...command.replacementExpected},data:organization})).count!==1)throw conflict();
   if((await tx.buildMediaAsset.updateMany({where:{...activeImages,id:source.id,...command.sourceExpected},data:{trashedAt:stamp}})).count!==1)throw conflict();
   return {action:command.action,sourceAssetId:source.id,replacementAssetId:replacement.id,organization,trashedAt:stamp.toISOString()} as const;
  }
  if(command.action==="trashSelection"){
   const stamp=new Date();
   for(const expected of command.folders){
    const root=await tx.buildProjectFileFolder.findFirst({where:{...activeFolderWhere,...expected},select:folderSelect});
    if(!root)throw conflict();
    const seen=new Set<string>([root.id]);let level=[root.id];
    // Independently trashed descendants keep their own restoration group.
    for(let depth=0;level.length;depth++){
     if(depth>=64||seen.size>10000)throw new MediaHttpError(413,"BUILD_PROJECT_FILE_SELECTION_TOO_LARGE");
     const rows=await tx.buildProjectFileFolder.findMany({where:{...activeFolderWhere,parentId:{in:level}},select:{id:true},take:10001-seen.size});
     level=[];for(const row of rows){if(seen.has(row.id))throw conflict();seen.add(row.id);level.push(row.id);}
    }
    const ids=[...seen];
    if(await tx.buildMediaAsset.findFirst({where:{...where,folderId:{in:ids},state:{in:["pending","purging"]}},select:{id:true}}))throw conflict();
    const children=ids.filter(id=>id!==root.id);
    if(children.length&&(await tx.buildProjectFileFolder.updateMany({where:{...activeFolderWhere,id:{in:children}},data:{trashRootId:root.id}})).count!==children.length)throw conflict();
    if((await tx.buildProjectFileFolder.updateMany({where:{...activeFolderWhere,...expected},data:{trashRootId:root.id,trashedAt:stamp}})).count!==1)throw conflict();
    await tx.buildMediaAsset.updateMany({where:{...readyWhere(scope),folderId:{in:ids},trashedAt:null},data:{trashedAt:stamp,folderTrashId:root.id}});
   }
   for(const asset of command.assets){
    const changed=await tx.buildMediaAsset.updateMany({where:{...readyWhere(scope),id:asset.assetId,...asset.expected,trashedAt:null},data:{trashedAt:stamp}});
    if(changed.count!==1)throw conflict();
   }
   return {action:command.action,folderIds:command.folders.map(x=>x.id),assetIds:command.assets.map(x=>x.assetId),trashedAt:stamp.toISOString()} as const;
  }
  if(command.action==="restoreFolder"){
   const expected=command.expected, stamp=new Date(command.trashedAt);
   const root=await tx.buildProjectFileFolder.findFirst({where:{...where,...expected,trashRootId:expected.id,trashedAt:stamp},select:folderSelect});
   if(!root||(root.parentId&&!await folderExists(root.parentId)))throw conflict();
   // Match the exact group, not all independently trashed files under the folder.
   if(await tx.buildMediaAsset.findFirst({where:{...where,folderTrashId:root.id,OR:[{state:{not:"ready"}},{trashedAt:null},{trashedAt:{not:stamp}}]},select:{id:true}}))throw conflict();
   await tx.buildMediaAsset.updateMany({where:{...readyWhere(scope),folderTrashId:root.id,trashedAt:stamp},data:{folderTrashId:null,trashedAt:null}});
   const restored=await tx.buildProjectFileFolder.updateMany({where:{...where,trashRootId:root.id},data:{trashRootId:null,trashedAt:null}});
   if(restored.count<1)throw conflict();
   return {action:command.action,folderId:root.id,trashedAt:null} as const;
  }
  if(command.action==="moveSelection"){
   // Check the destination's full ancestry in the same serializable transaction.
   // Moving a folder changes only its parent; all descendant asset identities remain intact.
   const selected=new Set(command.folders.map(folder=>folder.id));
   const visited=new Set<string>();
   let ancestor=command.parentId;
   while(ancestor){
    if(selected.has(ancestor)||visited.has(ancestor))throw conflict();
    visited.add(ancestor);
    const row=await tx.buildProjectFileFolder.findFirst({where:{...activeFolderWhere,id:ancestor},select:folderSelect});
    if(!row)throw notFound();ancestor=row.parentId;
   }
   for(const expected of command.folders){
    const current=await tx.buildProjectFileFolder.findFirst({where:{...activeFolderWhere,id:expected.id},select:folderSelect});
    if(!current)throw notFound();if(current.parentId!==expected.parentId||current.name!==expected.name)throw conflict();
    if(await tx.buildProjectFileFolder.findFirst({where:{...where,parentId:command.parentId,name:expected.name},select:{id:true}}))throw conflict();
   }
   for(const asset of command.assets){
    const current=await tx.buildMediaAsset.findFirst({where:{...readyWhere(scope),id:asset.assetId,trashedAt:null},select:assetSelect});
    if(!current)throw notFound();if(!same(current,asset.expected))throw conflict();
   }
   for(const expected of command.folders){
    const result=await tx.buildProjectFileFolder.updateMany({where:{...activeFolderWhere,...expected},data:{parentId:command.parentId}});if(result.count!==1)throw conflict();
   }
   for(const asset of command.assets){
    const result=await tx.buildMediaAsset.updateMany({where:{...readyWhere(scope),id:asset.assetId,trashedAt:null,...asset.expected},data:{folderId:command.parentId||null}});if(result.count!==1)throw conflict();
   }
   return {action:command.action,folderIds:command.folders.map(x=>x.id),assetIds:command.assets.map(x=>x.assetId),parentId:command.parentId} as const;
  }
  if(command.action==="createFolder"){
   if(command.parentId!==""&&!await folderExists(command.parentId))throw notFound();
   const location={...where,parentId:command.parentId,name:command.name};
   await tx.buildProjectFileFolder.createMany({data:[{...location,id:`folder_${randomUUID().replace(/-/g,"")}`}],skipDuplicates:true});
   const folder=await tx.buildProjectFileFolder.findFirst({where:{...location,trashRootId:null},select:folderSelect});if(!folder)throw conflict();
   return {action:command.action,folder} as const;
  }
  if(command.action==="renameFolder"||command.action==="deleteEmptyFolder"){
   const expected=command.expected;
   const folder=await tx.buildProjectFileFolder.findFirst({where:{...activeFolderWhere,id:expected.id},select:folderSelect});
   if(!folder)throw notFound();
   if(folder.parentId!==expected.parentId)throw conflict();
   if(command.action==="renameFolder"&&folder.name===command.name)return {action:command.action,folder} as const;
   if(folder.name!==expected.name)throw conflict();
   if(command.action==="renameFolder"){
    if(await tx.buildProjectFileFolder.findFirst({where:{...where,parentId:expected.parentId,name:command.name},select:{id:true}}))throw conflict();
    const changed=await tx.buildProjectFileFolder.updateMany({where:{...activeFolderWhere,...expected},data:{name:command.name}});
    if(changed.count!==1)throw conflict();
    return {action:command.action,folder:{...folder,name:command.name}} as const;
   }
   // Any retained or pending asset (including trash) or child prevents removal.
   if(await tx.buildProjectFileFolder.findFirst({where:{...where,parentId:expected.id},select:{id:true}})||await tx.buildMediaAsset.findFirst({where:{...where,folderId:expected.id},select:{id:true}}))throw new MediaHttpError(409,"BUILD_PROJECT_FOLDER_NOT_EMPTY");
   const removed=await tx.buildProjectFileFolder.deleteMany({where:{...activeFolderWhere,...expected}});
   if(removed.count!==1)throw conflict();
   return {action:command.action,folderId:expected.id} as const;
  }
  const assetWhere={...readyWhere(scope),id:command.assetId};
  if(command.action==="trashAsset"||command.action==="restoreAsset"){
   const asset=await tx.buildMediaAsset.findFirst({where:assetWhere,select:{...assetSelect,trashedAt:true,folderTrashId:true}});if(!asset)throw notFound();
   if(asset.folderTrashId)throw conflict();
   if(!same(asset,command.expected))throw conflict();
   if(command.action==="trashAsset"&&asset.trashedAt)return {action:command.action,assetId:asset.id,trashedAt:asset.trashedAt.toISOString()} as const;
   if(command.action==="restoreAsset"&&!asset.trashedAt)return {action:command.action,assetId:asset.id,trashedAt:null} as const;
   if(command.action==="restoreAsset"&&(asset.trashedAt?.toISOString()!==command.trashedAt||(asset.folderId!==null&&!await folderExists(asset.folderId))))throw conflict();
   const trashedAt=command.action==="trashAsset"?new Date():null;
   const changed=await tx.buildMediaAsset.updateMany({where:{...assetWhere,...command.expected,trashedAt:asset.trashedAt},data:{trashedAt}});
   if(changed.count!==1)throw conflict();
   return {action:command.action,assetId:asset.id,trashedAt:trashedAt?.toISOString()??null} as const;
  }
  const activeAssetWhere={...assetWhere,trashedAt:null};
  const asset=await tx.buildMediaAsset.findFirst({where:activeAssetWhere,select:assetSelect});if(!asset)throw notFound();
  const {expected,next}=command;
  if(next.displayName!==null&&!isProjectAssetNameForMime(next.displayName,asset.mimeType))throw invalid();
  if(next.folderId!==null&&!await folderExists(next.folderId))throw notFound();
  if(same(asset,next))return {action:command.action,assetId:asset.id,organization:next} as const;
  if(!same(asset,expected))throw conflict();
  const changed=await tx.buildMediaAsset.updateMany({where:{...activeAssetWhere,...expected},data:{folderId:next.folderId,displayName:next.displayName}});
  if(changed.count!==1)throw conflict();
  return {action:command.action,assetId:asset.id,organization:next} as const;
}
export async function listOwnedProjectFolders(scope:OrganizationScope,parentId:string,cursor:string|null,client:PrismaClient=prisma){
 if(!isProjectFolderParent(parentId)||(cursor!==null&&!isProjectFolderId(cursor)))throw invalid();
 return client.$transaction(async tx=>{
  await requireWritableMediaProject(tx,scope);
  const where={...scopeWhere(scope),parentId,trashRootId:null};
  if(parentId!==""&&!await tx.buildProjectFileFolder.findFirst({where:{...scopeWhere(scope),id:parentId,trashRootId:null},select:{id:true}}))throw notFound();
  if(cursor!==null&&!await tx.buildProjectFileFolder.findFirst({where:{...where,id:cursor},select:{id:true}}))throw notFound();
  const rows=await tx.buildProjectFileFolder.findMany({where:{...where,...(cursor?{id:{gt:cursor}}:{})},orderBy:{id:"asc"},take:41,select:folderSelect});
  const folders=rows.slice(0,40);return {folders,nextCursor:rows.length>40?folders.at(-1)!.id:null};
 },{isolationLevel:"Serializable"});
}
export async function requireOwnedProjectFolder(scope:OrganizationScope,folderId:string|null,client:PrismaClient=prisma){
 if(folderId===null)return;
 if(!isProjectFolderId(folderId)||!await client.buildProjectFileFolder.findFirst({where:{...scopeWhere(scope),id:folderId,trashRootId:null},select:{id:true}}))throw notFound();
}
export async function listOwnedTrashedProjectFolders(scope:OrganizationScope,cursor:string|null,client:PrismaClient=prisma){
 if(cursor!==null&&!isProjectFolderId(cursor))throw invalid();
 return client.$transaction(async tx=>{
  await requireWritableMediaProject(tx,scope);
  const where={...scopeWhere(scope),trashedAt:{not:null}};
  if(cursor!==null&&!await tx.buildProjectFileFolder.findFirst({where:{...where,id:cursor},select:{id:true}}))throw notFound();
  const rows=await tx.buildProjectFileFolder.findMany({where:{...where,...(cursor?{id:{gt:cursor}}:{})},orderBy:{id:"asc"},take:41,select:{...folderSelect,trashedAt:true}});
  const folders=rows.slice(0,40).map(row=>({...row,trashedAt:row.trashedAt!.toISOString()}));
  return {folders,nextCursor:rows.length>40?folders.at(-1)!.id:null};
 },{isolationLevel:"Serializable"});
}
/** Only enrich already-authorized canonical catalog rows. No raw storage identity exposed. */
export async function readOwnedFileOrganization(scope:OrganizationScope,ids:readonly string[],client:PrismaClient=prisma){
 if(ids.length>40)throw invalid();
 if(!ids.length)return [];
 return client.buildMediaAsset.findMany({where:{...readyWhere(scope),id:{in:[...ids]}},select:{id:true,folderId:true,displayName:true,trashedAt:true}});
}
