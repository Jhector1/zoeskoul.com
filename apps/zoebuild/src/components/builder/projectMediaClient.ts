import { isZoeBuildMediaByteLengthAllowed } from "@zoeskoul/build-application/project-file-types";
import {ZOEBUILD_PROJECT_LIMITS} from "@zoeskoul/build-executor-contracts";
/** Strict, untrusted JSON decoder for owner-authorized asset API results. */
import {PROJECT_FILE_MIME_BY_EXTENSION,projectFileMimeForName,isWebsiteLibraryFileMime,PROJECT_FILE_MAX_BYTES,type ProjectFileMime,isBuildMediaRasterProcessingEligible,BUILD_MEDIA_LIMITS} from "@zoeskoul/build-application/project-file-types";
import {parseFileOrganization,isProjectAssetNameForMime,isProjectFolderId,isProjectTrashTimestamp,parseSourceBackedFileInventory,type SourceBackedFileInventory,type FileOrganization} from "@/lib/build/projectFileOrganizationContract";
import {largeOriginalMime,multipartOriginalMime} from "@/lib/build/originalMultipartPolicy";
import {uploadMultipartProjectOriginal,type ProjectUploadProgress} from "./projectMultipartClient";
export type PrivateProjectImage = Readonly<{
  id:string;
  managedOriginal?:true;
  kind:"image";
  origin:"uploaded"|"generated";
  mimeType:"image/png"|"image/jpeg"|"image/webp"|"image/avif";
  width:number|null;
  height:number|null;
  byteLength:number;
  altText:string|null;
  previewPath:string;
  thumbnailPath?:string;
}>;

export type PrivateProjectVideo=Readonly<Omit<PrivateProjectImage,"kind"|"origin"|"mimeType">&{kind:"video";origin:"generated"|"uploaded";mimeType:"video/mp4";originalFileName?:string}>;
export type PrivateProjectFile=Readonly<Omit<PrivateProjectImage,"kind"|"origin"|"mimeType"|"width"|"height"|"altText">&{kind:"file";origin:"uploaded";mimeType:ProjectFileMime;originalFileName:string;width:null;height:null;altText:null}>;
export type PrivateProjectMedia=(PrivateProjectImage|PrivateProjectVideo|PrivateProjectFile)&Readonly<{organization?:FileOrganization;trashedAt?:string;sourceLinkCount?:number;sourcePaths?:string[]}>;
export function isOriginalOnlyImage(asset:PrivateProjectMedia|PrivateProjectImage):boolean {
  return !asset.managedOriginal&&asset.kind==="image"&&asset.origin==="uploaded"&&!isBuildMediaRasterProcessingEligible(asset.width,asset.height);
}
export type PrivateProjectImagePage = Readonly<{
  items:readonly PrivateProjectImage[];
  nextCursor:string|null;
}>;
const MAX_IMAGE_BYTES=ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes;
const ASSET_ID=/^[A-Za-z0-9_-]{10,128}$/;
const VALID_MIMES=new Set(["image/png","image/jpeg","image/webp","image/avif"]);

export function privateMediaPath(buildProjectId:string,assetId?:string):string {
  if(!buildProjectId || !/^[A-Za-z0-9_-]{4,128}$/.test(buildProjectId))
    throw new Error("INVALID_MEDIA_PROJECT_ID");
  const base=`/api/build/projects/${encodeURIComponent(buildProjectId)}/media`;
  if(assetId===undefined)return base;
  if(!ASSET_ID.test(assetId))throw new Error("INVALID_MEDIA_ASSET_ID");
  return `${base}/${encodeURIComponent(assetId)}`;
}

export function readPrivateProjectMediaPage(value:unknown,buildProjectId:string):{items:readonly PrivateProjectMedia[];nextCursor:string|null;sourceFiles?:SourceBackedFileInventory} {
  if(!value || typeof value!=="object" || Array.isArray(value))throw Error("INVALID_MEDIA_RESPONSE");
  const data=value as Record<string,unknown>;
  if(data.ok!==true || !Array.isArray(data.items) || data.items.length>40)throw Error("INVALID_MEDIA_RESPONSE");
  if(data.nextCursor!==null &&
     (typeof data.nextCursor!=="string" || !ASSET_ID.test(data.nextCursor)))
    throw Error("INVALID_MEDIA_CURSOR");
  const seen=new Set<string>();
  const items:PrivateProjectMedia[]=data.items.map((item:unknown)=>{
    if(!item || typeof item!=="object" || Array.isArray(item))throw Error("INVALID_MEDIA_ITEM");
    const row=item as Record<string,unknown>;
    if(typeof row.id!=="string" || !ASSET_ID.test(row.id) || seen.has(row.id) ||
       !((row.kind==="image"&&["generated","uploaded"].includes(String(row.origin))&&VALID_MIMES.has(String(row.mimeType)))||(row.kind==="video"&&row.mimeType==="video/mp4"&&((row.origin==="generated"&&row.originalFileName===undefined)||(row.origin==="uploaded"&&isProjectAssetNameForMime(row.originalFileName,"video/mp4"))))||(row.kind==="file"&&row.origin==="uploaded"&&typeof row.originalFileName==="string"&&projectFileMimeForName(row.originalFileName)!==null&&projectFileMimeForName(row.originalFileName)===row.mimeType&&row.width===null&&row.height===null&&row.altText===null)) ||
       !isZoeBuildMediaByteLengthAllowed({kind:row.kind,origin:row.origin,visibility:"private",mimeType:row.mimeType,byteLength:row.byteLength,managedOriginal:row.managedOriginal}, "receipt") ||
       (row.kind==="file"&&isWebsiteLibraryFileMime(String(row.mimeType))&&(row.byteLength as number)>PROJECT_FILE_MAX_BYTES) ||
       (row.width!==null && (!Number.isSafeInteger(row.width) || (row.width as number)<1)) ||
       (row.height!==null && (!Number.isSafeInteger(row.height) || (row.height as number)<1)) ||
       (row.altText!==null && (typeof row.altText!=="string" || row.altText.length>BUILD_MEDIA_LIMITS.altTextChars)) ||
       row.previewPath!==privateMediaPath(buildProjectId,row.id))
      throw Error("INVALID_MEDIA_ITEM");
    if(row.thumbnailPath!==undefined&&(row.kind!=="image"||row.thumbnailPath!==`${row.previewPath}/variants/image-thumb-v1`))throw Error("INVALID_MEDIA_THUMBNAIL");
    seen.add(row.id);
    const organization=row.organization===undefined?undefined:parseFileOrganization(row.organization);
    if(organization===null||(organization?.displayName!==null&&organization?.displayName!==undefined&&!isProjectAssetNameForMime(organization.displayName,String(row.mimeType))))throw Error("INVALID_MEDIA_ORGANIZATION");
    if(row.trashedAt!==undefined&&(!organization||!isProjectTrashTimestamp(row.trashedAt)))throw Error("INVALID_MEDIA_TRASH_STATE");
    if(row.sourceLinkCount!==undefined&&(!Number.isSafeInteger(row.sourceLinkCount)||(row.sourceLinkCount as number)<0||(row.sourceLinkCount as number)>ZOEBUILD_PROJECT_LIMITS.maxManagedBinaryFiles))throw Error("INVALID_MEDIA_SOURCE_LINK_COUNT");
    if(row.managedOriginal!==undefined&&(row.managedOriginal!==true||row.origin!=="uploaded"||row.width!==null||row.height!==null||(row.byteLength as number)>MAX_IMAGE_BYTES))throw Error("INVALID_MEDIA_ITEM");
    const paths=row.sourcePaths;
    if(paths!==undefined&&(!Array.isArray(paths)||paths.length!==row.sourceLinkCount||paths.some(path=>typeof path!=="string"||!path||path.length>1024||path.split("/").some(s=>!s||s==="."||s===".."))))throw Error("INVALID_MEDIA_SOURCE_PATHS");
    const shared={id:row.id,...(paths?{sourcePaths:paths as string[]}:{}),...(row.managedOriginal?{managedOriginal:true as const}:{}),...(typeof row.sourceLinkCount==="number"?{sourceLinkCount:row.sourceLinkCount}:{}),...(organization?{organization}:{}),...(typeof row.trashedAt==="string"?{trashedAt:row.trashedAt}:{}),
      width:row.width as number|null,height:row.height as number|null,
      byteLength:row.byteLength as number,altText:row.altText as string|null,
      previewPath:row.previewPath as string,...(typeof row.thumbnailPath==="string"?{thumbnailPath:row.thumbnailPath}:{})};
    if(row.kind==="file")return {...shared,kind:"file",origin:"uploaded",mimeType:row.mimeType as ProjectFileMime,originalFileName:row.originalFileName as string,width:null,height:null,altText:null};
    return row.kind==="video"?{...shared,kind:"video",origin:row.origin as PrivateProjectVideo["origin"],mimeType:"video/mp4",...(typeof row.originalFileName==="string"?{originalFileName:row.originalFileName}:{})}:{...shared,kind:"image",origin:row.origin as PrivateProjectImage["origin"],mimeType:row.mimeType as PrivateProjectImage["mimeType"]};
  });
  const sourceFiles=data.sourceFiles===undefined?undefined:parseSourceBackedFileInventory(data.sourceFiles);
  if(sourceFiles===null)throw Error("INVALID_SOURCE_FILE_INVENTORY");
  return {items,nextCursor:data.nextCursor as string|null,...(sourceFiles?{sourceFiles}:{})};
}

export function readPrivateMediaPage(value:unknown,buildProjectId:string):PrivateProjectImagePage {
 const page=readPrivateProjectMediaPage(value,buildProjectId);
 return {...page,items:page.items.filter((item):item is PrivateProjectImage=>item.kind==="image"&&!isOriginalOnlyImage(item))};
}

/** One receipt-checked image upload path for the composer and project file manager. */
export const ZOE_IMAGE_ATTACHMENT_TYPES=["image/png","image/jpeg","image/webp"] as const;
/** Browser MIME can be absent for a perfectly valid local WebP. The server still
 * verifies signature and decoded content before admitting storage. */
export function projectImageUploadMime(file:Pick<File,"name"|"type">):typeof ZOE_IMAGE_ATTACHMENT_TYPES[number]|null {
  return ZOE_IMAGE_ATTACHMENT_TYPES.find(type=>isProjectAssetNameForMime(file.name,type)&&(file.type===type||file.type===""||file.type==="application/octet-stream"))??null;
}
export function isSupportedProjectImage(file:File):boolean {
  return projectImageUploadMime(file)!==null&&file.size>0&&file.size<=MAX_IMAGE_BYTES;
}
async function sendPrivateProjectUpload(projectId:string,file:File,signal:AbortSignal,transport:typeof fetch,kind:"image"|"file"|"video",mimeType:string,folderId?:string){
  signal.throwIfAborted();
  const response=await transport(privateMediaPath(projectId),{method:"POST",credentials:"same-origin",headers:{"Content-Type":mimeType,"X-Zoe-File-Name":encodeURIComponent(file.name),...(folderId?{"X-Zoe-Upload-Folder":folderId}:{})},body:file,signal});
  const data=await response.json().catch(()=>null);
  const label=kind==="image"?"Image":"File";
  if(!response.ok&&data?.code==="MEDIA_STORAGE_CAPACITY_REQUIRED")throw Error("Not enough available account storage. Free storage or change your plan.");
  if(!response.ok&&(response.status===413||data?.code==="BUILD_MEDIA_REQUEST_TOO_LARGE"))throw Error(`This upload exceeds the current ${MAX_IMAGE_BYTES/1024**2} MiB upload transport limit.`);
  if(!response.ok||data?.ok!==true||!data.asset){
    const code=typeof data?.code==="string"&&/^[A-Z][A-Z0-9_]{0,95}$/.test(data.code)?data.code:null;
    const requestId=typeof data?.requestId==="string"&&/^[a-f0-9-]{36}$/.test(data.requestId)?data.requestId:null;
    const detail=` (${response.status}${code?` · ${code}`:""}${requestId?` · request ${requestId}`:""})`;
    if(code==="BUILD_MEDIA_IMAGE_DECODE_INVALID"||code==="BUILD_MEDIA_SIGNATURE_INVALID")throw Error("Image bytes could not be decoded as a supported single-frame image."+detail);
    throw Error(`${label} upload could not be confirmed. Retry the same file to reuse its storage identity.${detail}`);
  }
  const page=readPrivateProjectMediaPage({ok:true,items:[data.asset],nextCursor:null},projectId);
  const asset=page.items[0];
  if(page.items.length!==1||asset?.kind!==kind||(folderId!==undefined&&!asset.organization)||asset.origin!=="uploaded"||asset.mimeType!==mimeType||asset.byteLength!==file.size||!/^asset_[a-f0-9]{32}$/.test(asset.id)||((asset.kind==="file"||asset.kind==="video")&&asset.originalFileName!==file.name))throw Error(`${label} upload receipt invalid.`);
  signal.throwIfAborted();return asset;
}
export async function uploadPrivateProjectImage(projectId:string,file:File,signal:AbortSignal,transport:typeof fetch=fetch,folderId?:string):Promise<PrivateProjectImage&Readonly<{organization?:FileOrganization;trashedAt?:string}>> {
  const mimeType=projectImageUploadMime(file);
  if(!mimeType||!isSupportedProjectImage(file))throw Error(`Choose a PNG, JPEG or WebP image up to ${MAX_IMAGE_BYTES/1024**2} MiB.`);
  if(folderId!==undefined&&!isProjectFolderId(folderId))throw Error("Invalid folder or filename.");
  const asset=await sendPrivateProjectUpload(projectId,file,signal,transport,"image",mimeType,folderId);
  if(asset.kind!=="image")throw Error("Image upload receipt invalid.");return asset;
}

/** Same private endpoint, exact receipt and browser scope as image uploads. */
export async function uploadPrivateProjectFile(projectId:string,file:File,signal:AbortSignal,transport:typeof fetch=fetch,folderId?:string):Promise<PrivateProjectFile&Readonly<{organization?:FileOrganization;trashedAt?:string}>>{
  const mimeType=projectFileMimeForName(file.name);
  if(folderId!==undefined&&!isProjectFolderId(folderId))throw Error("Invalid destination folder.");
  if(!mimeType||file.size<1||file.size>PROJECT_FILE_MAX_BYTES)throw Error(`Choose a supported file up to ${PROJECT_FILE_MAX_BYTES/1024**2} MiB.`);
  const asset=await sendPrivateProjectUpload(projectId,file,signal,transport,"file",mimeType,folderId);
  if(asset.kind!=="file")throw Error("File upload receipt invalid.");return asset;
}

export async function uploadPrivateProjectVideo(projectId:string,file:File,signal:AbortSignal,transport:typeof fetch=fetch,folderId?:string){
  if(!isProjectAssetNameForMime(file.name,"video/mp4")||file.size<1||file.size>MAX_IMAGE_BYTES||(folderId!==undefined&&!isProjectFolderId(folderId)))throw Error(`Choose a supported MP4 video up to ${MAX_IMAGE_BYTES/1024**2} MiB.`);
  const asset=await sendPrivateProjectUpload(projectId,file,signal,transport,"video","video/mp4",folderId);
  if(asset.kind!=="video")throw Error("Video upload receipt invalid.");return asset;
}

/** Shared format selection for every project-owned upload surface. */
export const PROJECT_UPLOAD_ACCEPT=[...ZOE_IMAGE_ATTACHMENT_TYPES,".mp4",...Object.keys(PROJECT_FILE_MIME_BY_EXTENSION).map(ext=>`.${ext}`)].join(",");
export function projectUploadKind(file:File):"image"|"video"|"file"|null {
  if(isSupportedProjectImage(file))return "image";
  if(file.size<1)return null;
  if(file.size>PROJECT_FILE_MAX_BYTES){const mime=largeOriginalMime(file.name,file.size);return mime==="video/mp4"?"video":mime?.startsWith("image/")?"image":mime?"file":null;}
  if(isProjectAssetNameForMime(file.name,"video/mp4"))return "video";
  return projectFileMimeForName(file.name)?"file":null;
}
export async function uploadPrivateProjectAsset(projectId:string,file:File,signal:AbortSignal,transport:typeof fetch=fetch,folderId?:string,onProgress?:(progress:ProjectUploadProgress)=>void,allMultipart=false):Promise<PrivateProjectMedia>{
  const kind=projectUploadKind(file);
  if((allMultipart||file.size>MAX_IMAGE_BYTES)&&kind!==null){
    if(folderId!==undefined&&!isProjectFolderId(folderId))throw Error("Invalid destination folder.");
    const mimeType=multipartOriginalMime(file.name,file.size);if(!mimeType)throw Error("Unsupported file format.");
    const raw=await uploadMultipartProjectOriginal({base:privateMediaPath(projectId),projectId,file,mimeType,folderId,signal,transport,onProgress});
    const asset=readPrivateProjectMediaPage({ok:true,items:[raw],nextCursor:null},projectId).items[0];
    if(!asset||asset.kind!==kind||asset.origin!=="uploaded"||asset.mimeType!==mimeType||asset.byteLength!==file.size||(asset.kind!=="image"&&asset.originalFileName!==file.name)||!asset.organization)throw Error("Invalid upload completion receipt.");
    return asset;
  }
  if(kind==="image")return uploadPrivateProjectImage(projectId,file,signal,transport,folderId);
  if(kind==="video")return uploadPrivateProjectVideo(projectId,file,signal,transport,folderId);
  if(kind==="file")return uploadPrivateProjectFile(projectId,file,signal,transport,folderId);
  throw Error("Choose a supported image, video, audio, font, icon or document.");
}
