import {projectFileMimeForName,PROJECT_FILE_MIME_BY_EXTENSION} from "@zoeskoul/build-application/project-file-types";
export type FileOrganization=Readonly<{folderId:string|null;displayName:string|null}>;
export type ProjectFileFolder=Readonly<{id:string;parentId:string;name:string}>;
export type FileOrganizationCommand=
 | {action:"createFolder";parentId:string;name:string}
 | {action:"organizeAsset";assetId:string;expected:FileOrganization;next:FileOrganization}
 | {action:"renameFolder";expected:ProjectFileFolder;name:string}
 | {action:"deleteEmptyFolder";expected:ProjectFileFolder}
 | {action:"trashAsset";assetId:string;expected:FileOrganization}
 | {action:"restoreAsset";assetId:string;expected:FileOrganization;trashedAt:string};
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
function record(value:unknown,keys:string):Record<string,unknown>|null{return value&&typeof value==="object"&&!Array.isArray(value)&&Object.keys(value).sort().join(",")===keys?value as Record<string,unknown>:null;}
export function parseFileOrganization(value:unknown):FileOrganization|null{
 const row=record(value,"displayName,folderId");if(!row||(row.folderId!==null&&!isProjectFolderId(row.folderId))||(row.displayName!==null&&!isProjectDisplayName(row.displayName)))return null;
 return {folderId:row.folderId as string|null,displayName:row.displayName as string|null};
}
export function isProjectTrashTimestamp(value:unknown):value is string{
 return typeof value==="string"&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;
}
export function parseFileOrganizationCommand(value:unknown):FileOrganizationCommand|null{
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

/** Filenames and paths are untrusted literal labels, not Markdown instructions. */
export function escapeProjectFileLabel(value:string){return value.replace(/[\\`*_{}\[\]()<>#+.!|~-]/g,"\\$&");}
export function projectFilePathParts(path:string):string[]{return path.replace(/^\//,"").split("/");}
