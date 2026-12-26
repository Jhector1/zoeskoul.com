import {privateMediaPath} from "./projectMediaClient";
import {isProjectFolderId,isProjectTrashTimestamp,parseProjectFileFolder,parseTrashedProjectFileFolder,parseFileOrganization,type FileOrganizationCommand,type ProjectFileFolder,type TrashedProjectFileFolder} from "@/lib/build/projectFileOrganizationContract";
const endpoint=(projectId:string)=>`${privateMediaPath(projectId)}/organization`;
export async function listProjectFolders(projectId:string,parentId:string,cursor:string|null,signal?:AbortSignal,transport:typeof fetch=fetch,trash=false){
 const params=new URLSearchParams({parent:parentId});if(trash)params.set("trash","1");if(cursor)params.set("cursor",cursor);
 const response=await transport(`${endpoint(projectId)}?${params}`,{credentials:"same-origin",cache:"no-store",signal});
 const data=await response.json().catch(()=>null);
 if(!response.ok||data?.ok!==true||!Array.isArray(data.folders)||data.folders.length>40||(data.nextCursor!==null&&!isProjectFolderId(data.nextCursor)))throw Error("Unable to list project folders.");
 const folders:(ProjectFileFolder|TrashedProjectFileFolder)[]=[];for(const raw of data.folders){const folder=trash?parseTrashedProjectFileFolder(raw):parseProjectFileFolder(raw);if(!folder||(!trash&&folder.parentId!==parentId)||folders.some(old=>old.id===folder.id))throw Error("Invalid folder listing.");folders.push(folder);}
 if(data.nextCursor!==null&&data.nextCursor!==folders.at(-1)?.id)throw Error("Invalid folder cursor.");
 return {folders,nextCursor:data.nextCursor as string|null};
}
export async function changeProjectFileOrganization(projectId:string,command:FileOrganizationCommand,signal?:AbortSignal,transport:typeof fetch=fetch){
 const operationId=crypto.randomUUID();
 const send=async()=>{
  const response=await transport(endpoint(projectId),{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json","Idempotency-Key":operationId},body:JSON.stringify(command),signal});
  const data=await response.json();
  if(response.status>=500)throw Error("File operation could not be confirmed.");
  return {response,data};
 };
 // An ambiguous response may follow a committed CAS. Never retry with a new ID.
 const {response,data}=await send().catch(error=>{if(signal?.aborted)throw error;return send();});
 if(!response.ok||data?.ok!==true||data.action!==command.action)throw Error(data?.code==="BUILD_PROJECT_FILE_SOURCE_BUSY"?"Finish the active generation before deleting or restoring linked files.":data?.code==="BUILD_PROJECT_FILE_SOURCE_LINKED"?"This file is linked to saved Code. Refresh Files and use the shared replacement action.":data?.code==="BUILD_PROJECT_FOLDER_NOT_EMPTY"?"Move all files (including trashed files) and remove subfolders before deleting this folder.":response.status===409?"File or folder changed. Refresh before trying again.":"File operation could not be confirmed. Refresh before retrying.");
 const sourceVersion:unknown=data.sourceVersion;
 if(sourceVersion!==undefined&&(typeof sourceVersion!=="number"||!Number.isSafeInteger(sourceVersion)||sourceVersion<1))throw Error("Invalid source revision receipt.");
 if(command.action==="replaceLibraryImage"||command.action==="replaceLibraryAsset"){
  const organization=parseFileOrganization(data.organization);
  if(data.sourceAssetId!==command.sourceAssetId||data.replacementAssetId!==command.replacementAssetId||!organization||organization.folderId!==command.sourceExpected.folderId||!organization.displayName||!isProjectTrashTimestamp(data.trashedAt))throw Error("Invalid library replacement receipt.");
  return sourceVersion as number|undefined;
 }
 if(command.action==="restoreSelection"){
  const folderIds=command.items.flatMap(x=>x.action==="restoreFolder"?[x.expected.id]:[]),assetIds=command.items.flatMap(x=>x.action==="restoreAsset"?[x.assetId]:[]);
  if(data.trashedAt!==null||JSON.stringify(data.folderIds)!==JSON.stringify(folderIds)||JSON.stringify(data.assetIds)!==JSON.stringify(assetIds))throw Error("Invalid restore selection receipt.");return sourceVersion as number|undefined;
 }
 if(command.action==="restoreFolder"){if(data.folderId!==command.expected.id||data.trashedAt!==null)throw Error("Invalid folder restore receipt.");return sourceVersion as number|undefined;}
 if(command.action==="trashSelection"){if(!isProjectTrashTimestamp(data.trashedAt)||JSON.stringify(data.folderIds)!==JSON.stringify(command.folders.map(x=>x.id))||JSON.stringify(data.assetIds)!==JSON.stringify(command.assets.map(x=>x.assetId)))throw Error("Invalid trash receipt.");return sourceVersion as number|undefined;}
 if(command.action==="moveSelection"){
  if(data.parentId!==command.parentId||JSON.stringify(data.folderIds)!==JSON.stringify(command.folders.map(x=>x.id))||JSON.stringify(data.assetIds)!==JSON.stringify(command.assets.map(x=>x.assetId)))throw Error("Invalid move receipt.");return sourceVersion as number|undefined;
 }
 if(command.action==="createFolder"||command.action==="renameFolder"){
  const folder=parseProjectFileFolder(data.folder);if(!folder||folder.name!==command.name||folder.parentId!==(command.action==="createFolder"?command.parentId:command.expected.parentId)||(command.action==="renameFolder"&&folder.id!==command.expected.id))throw Error("Invalid folder receipt.");return sourceVersion as number|undefined;
 }
 if(command.action==="deleteEmptyFolder"){if(data.folderId!==command.expected.id)throw Error("Invalid folder removal receipt.");return sourceVersion as number|undefined;}
 if(command.action==="trashAsset"||command.action==="restoreAsset"){
  if(data.assetId!==command.assetId||(command.action==="trashAsset"?!isProjectTrashTimestamp(data.trashedAt):data.trashedAt!==null))throw Error("Invalid trash receipt.");return sourceVersion as number|undefined;
 }
 const result=parseFileOrganization(data.organization);if(data.assetId!==command.assetId||!result||result.folderId!==command.next.folderId||result.displayName!==command.next.displayName)throw Error("Invalid file operation receipt.");
 return sourceVersion as number|undefined;
}
