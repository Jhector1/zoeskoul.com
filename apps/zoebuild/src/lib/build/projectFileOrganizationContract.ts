import {ZOEBUILD_PROJECT_LIMITS} from "@zoeskoul/build-executor-contracts";
import {projectFileMimeForName,PROJECT_FILE_MIME_BY_EXTENSION} from "@zoeskoul/build-application/project-file-types";
export const PROJECT_FILE_ORGANIZATION_SELECTION_LIMIT=200;
export type FileOrganization=Readonly<{folderId:string|null;displayName:string|null}>;
export type ProjectFileFolder=Readonly<{id:string;parentId:string;name:string}>;
export type TrashedProjectFileFolder=ProjectFileFolder & Readonly<{trashedAt:string}>;
type LibraryReplacementPayload={sourceAssetId:string;replacementAssetId:string;sourceExpected:FileOrganization;replacementExpected:FileOrganization};
export type ProjectFileRestoreCommand=
 | {action:"restoreFolder";expected:ProjectFileFolder;trashedAt:string}
 | {action:"restoreAsset";assetId:string;expected:FileOrganization;trashedAt:string};
export type FileOrganizationCommand=
 | ({action:"replaceLibraryImage"}&LibraryReplacementPayload)
 | ({action:"replaceLibraryAsset"}&LibraryReplacementPayload)
 | {action:"createFolder";parentId:string;name:string}
 | {action:"moveSelection";parentId:string;folders:readonly ProjectFileFolder[];assets:readonly {assetId:string;expected:FileOrganization}[]}
 | {action:"trashSelection";folders:readonly ProjectFileFolder[];assets:readonly {assetId:string;expected:FileOrganization}[]}
 | ProjectFileRestoreCommand
 | {action:"restoreSelection";items:readonly ProjectFileRestoreCommand[]}
 | {action:"organizeAsset";assetId:string;expected:FileOrganization;next:FileOrganization}
 | {action:"renameFolder";expected:ProjectFileFolder;name:string}
 | {action:"deleteEmptyFolder";expected:ProjectFileFolder}
 | {action:"trashAsset";assetId:string;expected:FileOrganization};
const assetId=/^[A-Za-z0-9_-]{10,128}$/;
const folderId=/^folder_[a-f0-9]{32}$/;
const forbidden=/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\/\\<>:"|?*]/u;
export function isProjectFolderId(value:unknown):value is string{return typeof value==="string"&&folderId.test(value);}
export function isProjectFolderParent(value:unknown):value is string{return value===""||isProjectFolderId(value);}
function safeName(value:unknown,max:number):value is string{return typeof value==="string"&&value.length>0&&value.length<=max&&value===value.trim()&&!value.startsWith(".")&&!value.endsWith(".")&&!forbidden.test(value);}
export function isProjectFolderName(value:unknown):value is string{return safeName(value,80);}
export function isProjectDisplayName(value:unknown):value is string{return safeName(value,240);}
const mediaExtensions:Record<string,readonly string[]>={"image/png":["png"],"image/jpeg":["jpg","jpeg"],"image/webp":["webp"],"image/avif":["avif"],"video/mp4":["mp4"]};
export function isProjectAssetNameForMime(name:unknown,mime:string):name is string{
 if(!isProjectDisplayName(name))return false;
 const ext=name.slice(name.lastIndexOf(".")+1).toLowerCase();
 return name.includes(".")&&(Object.hasOwn(mediaExtensions,mime)?mediaExtensions[mime].includes(ext):projectFileMimeForName(name)===mime);
}
export function projectAssetDefaultName(asset:{id:string;mimeType:string;originalFileName?:string|null}):string{
 if(isProjectAssetNameForMime(asset.originalFileName,asset.mimeType))return asset.originalFileName;
 if(assetId.test(asset.id)&&Object.hasOwn(mediaExtensions,asset.mimeType))return `${asset.id}.${mediaExtensions[asset.mimeType][0]}`;
 const ext=Object.entries(PROJECT_FILE_MIME_BY_EXTENSION).find(([,mime])=>mime===asset.mimeType)?.[0];
 if(assetId.test(asset.id)&&ext)return `${asset.id}.${ext}`;
 throw Error("INVALID_PROJECT_ASSET_NAME");
}
/** Keep the visible name when possible; a different image format needs its own extension. */
export function projectLibraryReplacementName(source:{id:string;mimeType:string;displayName:string|null;originalFileName?:string|null},replacement:{id:string;mimeType:string}):string{
 const old=source.displayName??projectAssetDefaultName(source);
 if(!isProjectAssetNameForMime(old,source.mimeType))throw Error("INVALID_PROJECT_ASSET_NAME");
 if(source.mimeType===replacement.mimeType)return old;
 const extension=projectAssetDefaultName(replacement).split(".").at(-1)!;
 const candidate=old.slice(0,old.lastIndexOf("."))+"."+extension;
 if(!isProjectAssetNameForMime(candidate,replacement.mimeType))throw Error("INVALID_PROJECT_ASSET_NAME");
 return candidate;
}
function record(value:unknown,keys:string):Record<string,unknown>|null{return value&&typeof value==="object"&&!Array.isArray(value)&&Object.keys(value).sort().join(",")===keys?value as Record<string,unknown>:null;}
export function parseFileOrganization(value:unknown):FileOrganization|null{
 const row=record(value,"displayName,folderId");if(!row||(row.folderId!==null&&!isProjectFolderId(row.folderId))||(row.displayName!==null&&!isProjectDisplayName(row.displayName)))return null;
 return {folderId:row.folderId as string|null,displayName:row.displayName as string|null};
}
export function isProjectTrashTimestamp(value:unknown):value is string{
 return typeof value==="string"&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;
}
export function parseFileOrganizationCommand(value:unknown):FileOrganizationCommand|null{
 const replacement=record(value,"action,replacementAssetId,replacementExpected,sourceAssetId,sourceExpected");
 if(replacement?.action==="replaceLibraryImage"||replacement?.action==="replaceLibraryAsset"){
  if(typeof replacement.sourceAssetId!=="string"||typeof replacement.replacementAssetId!=="string"||!assetId.test(replacement.sourceAssetId)||!assetId.test(replacement.replacementAssetId)||replacement.sourceAssetId===replacement.replacementAssetId)return null;
  const sourceExpected=parseFileOrganization(replacement.sourceExpected),replacementExpected=parseFileOrganization(replacement.replacementExpected);
  return sourceExpected&&replacementExpected&&sourceExpected.folderId===replacementExpected.folderId?{action:replacement.action,sourceAssetId:replacement.sourceAssetId,replacementAssetId:replacement.replacementAssetId,sourceExpected,replacementExpected}:null;
 }
 const batch=record(value,"action,assets,folders,parentId")??record(value,"action,assets,folders");
 if(batch?.action==="moveSelection"||batch?.action==="trashSelection"){
  if((batch.action==="moveSelection"?!isProjectFolderParent(batch.parentId):Object.hasOwn(batch,"parentId"))||!Array.isArray(batch.folders)||!Array.isArray(batch.assets)||batch.folders.length+batch.assets.length<1||batch.folders.length+batch.assets.length>PROJECT_FILE_ORGANIZATION_SELECTION_LIMIT)return null;
  const folders:ProjectFileFolder[]=[],assets:{assetId:string;expected:FileOrganization}[]=[];
  for(const raw of batch.folders){const folder=parseProjectFileFolder(raw);if(!folder||folders.some(x=>x.id===folder.id))return null;folders.push(folder);}
  for(const raw of batch.assets){const asset=record(raw,"assetId,expected");if(!asset||typeof asset.assetId!=="string"||!assetId.test(asset.assetId)||assets.some(x=>x.assetId===asset.assetId))return null;const expected=parseFileOrganization(asset.expected);if(!expected)return null;assets.push({assetId:asset.assetId,expected});}
  // UI selections are siblings in one folder; reject ambiguous overlapping subtrees.
  const origins=new Set([...folders.map(x=>x.parentId),...assets.map(x=>x.expected.folderId??"")]);
  if(origins.size!==1)return null;
  if(batch.action==="trashSelection")return {action:"trashSelection",folders,assets};
  if(!isProjectFolderParent(batch.parentId)||origins.has(batch.parentId))return null;
  return {action:"moveSelection",parentId:batch.parentId,folders,assets};
 }
 const selection=record(value,"action,items");
 if(selection?.action==="restoreSelection"){
  if(!Array.isArray(selection.items)||selection.items.length<1||selection.items.length>PROJECT_FILE_ORGANIZATION_SELECTION_LIMIT)return null;
  const items:ProjectFileRestoreCommand[]=[],seen=new Set<string>();
  for(const raw of selection.items){
   if(!raw||typeof raw!=="object"||(raw.action!=="restoreFolder"&&raw.action!=="restoreAsset"))return null;
   const item=parseFileOrganizationCommand(raw);
   if(!item||(item.action!=="restoreFolder"&&item.action!=="restoreAsset"))return null;
   const key=item.action+":"+(item.action==="restoreFolder"?item.expected.id:item.assetId);
   if(seen.has(key))return null;seen.add(key);items.push(item);
  }
  // Restore retained folder groups first, then individually trashed assets.
  return {action:"restoreSelection",items:[...items.filter(x=>x.action==="restoreFolder"),...items.filter(x=>x.action==="restoreAsset")]};
 }
 const restoreFolder=record(value,"action,expected,trashedAt");
 if(restoreFolder?.action==="restoreFolder"&&isProjectTrashTimestamp(restoreFolder.trashedAt)){const expected=parseProjectFileFolder(restoreFolder.expected);return expected?{action:"restoreFolder",expected,trashedAt:restoreFolder.trashedAt}:null;}
 const rename=record(value,"action,expected,name");
 if(rename?.action==="renameFolder"&&isProjectFolderName(rename.name)){const expected=parseProjectFileFolder(rename.expected);return expected?{action:"renameFolder",expected,name:rename.name}:null;}
 const remove=record(value,"action,expected");
 if(remove?.action==="deleteEmptyFolder"){const expected=parseProjectFileFolder(remove.expected);return expected?{action:"deleteEmptyFolder",expected}:null;}
 const trash=record(value,"action,assetId,expected");
 if(trash?.action==="trashAsset"&&typeof trash.assetId==="string"&&assetId.test(trash.assetId)){const expected=parseFileOrganization(trash.expected);return expected?{action:"trashAsset",assetId:trash.assetId,expected}:null;}
 const restore=record(value,"action,assetId,expected,trashedAt");
 if(restore?.action==="restoreAsset"&&typeof restore.assetId==="string"&&assetId.test(restore.assetId)&&isProjectTrashTimestamp(restore.trashedAt)){const expected=parseFileOrganization(restore.expected);return expected?{action:"restoreAsset",assetId:restore.assetId,expected,trashedAt:restore.trashedAt}:null;}

 const create=record(value,"action,name,parentId");if(create?.action==="createFolder"&&isProjectFolderParent(create.parentId)&&isProjectFolderName(create.name))return {action:"createFolder",parentId:create.parentId,name:create.name};
 const change=record(value,"action,assetId,expected,next");if(change?.action!=="organizeAsset"||typeof change.assetId!=="string"||!assetId.test(change.assetId))return null;
 const expected=parseFileOrganization(change.expected),next=parseFileOrganization(change.next);return expected&&next?{action:"organizeAsset",assetId:change.assetId,expected,next}:null;
}
export function parseProjectFileFolder(value:unknown):ProjectFileFolder|null{
 const row=record(value,"id,name,parentId");return row&&isProjectFolderId(row.id)&&isProjectFolderParent(row.parentId)&&isProjectFolderName(row.name)?{id:row.id,parentId:row.parentId,name:row.name}:null;
}

export function parseTrashedProjectFileFolder(value:unknown):TrashedProjectFileFolder|null {
 const row=record(value,"id,name,parentId,trashedAt");if(!row||!isProjectTrashTimestamp(row.trashedAt))return null;
 const folder=parseProjectFileFolder({id:row.id,parentId:row.parentId,name:row.name});return folder?{...folder,trashedAt:row.trashedAt}:null;
}
/** Filenames and paths are untrusted literal labels, not Markdown instructions. */
export function escapeProjectFileLabel(value:string){return value.replace(/[\\`*_{}\[\]()<>#+.!|~-]/g,"\\$&");}
export function projectFilePathParts(path:string):string[]{return path.replace(/^\//,"").split("/");}

/** Read-only projection of the current committed source, not a second catalog. */
export type SourceBackedFileInventory=Readonly<{sourceVersion:number;files:readonly Readonly<{inline?:true;nodeId:string;path:string;mimeType:string;byteLength:number}>[]}>;
export function parseSourceBackedFileInventory(value:unknown):SourceBackedFileInventory|null{
 if(!value||typeof value!=="object"||Array.isArray(value))return null;
 const row=value as Record<string,unknown>;
 if(!Number.isSafeInteger(row.sourceVersion)||Number(row.sourceVersion)<1||!Array.isArray(row.files)||row.files.length>ZOEBUILD_PROJECT_LIMITS.maxFiles)return null;
 const files:SourceBackedFileInventory["files"][number][]=[],ids=new Set<string>(),paths=new Set<string>();
 for(const item of row.files){
  if(!item||typeof item!=="object"||Array.isArray(item))return null;
  const {nodeId,path,mimeType,byteLength,inline}=item as Record<string,unknown>;
  if(typeof nodeId!=="string"||!/^[A-Za-z0-9_-]{4,128}$/.test(nodeId)||ids.has(nodeId)||typeof path!=="string"||!path||path.length>1024||/[\\\x00-\x1f]/.test(path)||path.split("/").some(s=>!s||s==="."||s==="..")||paths.has(path.toLowerCase())||typeof mimeType!=="string"||!/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(mimeType)||mimeType.length>100||!Number.isSafeInteger(byteLength)||Number(byteLength)<1||Number(byteLength)>ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes)return null;
  ids.add(nodeId);paths.add(path.toLowerCase());files.push({nodeId,path,mimeType,byteLength:Number(byteLength),...(inline===true?{inline:true as const}:{})});
 }
 return {sourceVersion:Number(row.sourceVersion),files};
}
