import "server-only";
import {randomUUID} from "node:crypto";
import type {Prisma,PrismaClient} from "@zoeskoul/db";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {requireWritableMediaProject} from "./prismaBuildMediaCatalog";
import {MediaHttpError} from "./privateMediaTransport";
import {parseFileOrganizationCommand,isProjectAssetNameForMime,isProjectFolderParent,isProjectFolderId,type FileOrganization} from "./projectFileOrganizationContract";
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
 return client.$transaction(tx=>organizeOwnedProjectFileInTransaction(tx,scope,value),{isolationLevel:"Serializable"});
}

/** The same metadata operation inside an already authorized serializable transaction. */
export async function organizeOwnedProjectFileInTransaction(tx:Prisma.TransactionClient,scope:OrganizationScope,value:unknown){
 const command=parseFileOrganizationCommand(value);if(!command)throw invalid();
  await requireWritableMediaProject(tx,scope);
  const where=scopeWhere(scope);
  const folderExists=async(id:string)=>!!await tx.buildProjectFileFolder.findFirst({where:{...where,id},select:{id:true}});
  if(command.action==="createFolder"){
   if(command.parentId!==""&&!await folderExists(command.parentId))throw notFound();
   const location={...where,parentId:command.parentId,name:command.name};
   await tx.buildProjectFileFolder.createMany({data:[{...location,id:`folder_${randomUUID().replace(/-/g,"")}`}],skipDuplicates:true});
   const folder=await tx.buildProjectFileFolder.findFirst({where:location,select:folderSelect});if(!folder)throw conflict();
   return {action:command.action,folder} as const;
  }
  if(command.action==="renameFolder"||command.action==="deleteEmptyFolder"){
   const expected=command.expected;
   const folder=await tx.buildProjectFileFolder.findFirst({where:{...where,id:expected.id},select:folderSelect});
   if(!folder)throw notFound();
   if(folder.parentId!==expected.parentId)throw conflict();
   if(command.action==="renameFolder"&&folder.name===command.name)return {action:command.action,folder} as const;
   if(folder.name!==expected.name)throw conflict();
   if(command.action==="renameFolder"){
    if(await tx.buildProjectFileFolder.findFirst({where:{...where,parentId:expected.parentId,name:command.name},select:{id:true}}))throw conflict();
    const changed=await tx.buildProjectFileFolder.updateMany({where:{...where,...expected},data:{name:command.name}});
    if(changed.count!==1)throw conflict();
    return {action:command.action,folder:{...folder,name:command.name}} as const;
   }
   // Any retained or pending asset (including trash) or child prevents removal.
   if(await tx.buildProjectFileFolder.findFirst({where:{...where,parentId:expected.id},select:{id:true}})||await tx.buildMediaAsset.findFirst({where:{...where,folderId:expected.id},select:{id:true}}))throw new MediaHttpError(409,"BUILD_PROJECT_FOLDER_NOT_EMPTY");
   const removed=await tx.buildProjectFileFolder.deleteMany({where:{...where,...expected}});
   if(removed.count!==1)throw conflict();
   return {action:command.action,folderId:expected.id} as const;
  }
  const assetWhere={...readyWhere(scope),id:command.assetId};
  if(command.action==="trashAsset"||command.action==="restoreAsset"){
   const asset=await tx.buildMediaAsset.findFirst({where:assetWhere,select:{...assetSelect,trashedAt:true}});if(!asset)throw notFound();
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
  const where={...scopeWhere(scope),parentId};
  if(parentId!==""&&!await tx.buildProjectFileFolder.findFirst({where:{...scopeWhere(scope),id:parentId},select:{id:true}}))throw notFound();
  if(cursor!==null&&!await tx.buildProjectFileFolder.findFirst({where:{...where,id:cursor},select:{id:true}}))throw notFound();
  const rows=await tx.buildProjectFileFolder.findMany({where:{...where,...(cursor?{id:{gt:cursor}}:{})},orderBy:{id:"asc"},take:41,select:folderSelect});
  const folders=rows.slice(0,40);return {folders,nextCursor:rows.length>40?folders.at(-1)!.id:null};
 },{isolationLevel:"Serializable"});
}
export async function requireOwnedProjectFolder(scope:OrganizationScope,folderId:string|null,client:PrismaClient=prisma){
 if(folderId===null)return;
 if(!isProjectFolderId(folderId)||!await client.buildProjectFileFolder.findFirst({where:{...scopeWhere(scope),id:folderId},select:{id:true}}))throw notFound();
}
/** Only enrich already-authorized canonical catalog rows. No raw storage identity exposed. */
export async function readOwnedFileOrganization(scope:OrganizationScope,ids:readonly string[],client:PrismaClient=prisma){
 if(ids.length>40)throw invalid();
 if(!ids.length)return [];
 return client.buildMediaAsset.findMany({where:{...readyWhere(scope),id:{in:[...ids]}},select:{id:true,folderId:true,displayName:true,trashedAt:true}});
}
