/** Private original storage policy; independent from AI/provider processing limits.
 * Images use file-backed decoding; large documents/video use range inspection. The 16 MiB chunk envelope covers all V1 plans. */
import {projectFileMimeForName,PROJECT_FILE_MAX_BYTES,PRIVATE_ORIGINAL_PART_BYTES,PRIVATE_ORIGINAL_MAX_PARTS,isWebsiteLibraryFileMime} from "@zoeskoul/build-application/project-file-types";
import {isProjectAssetNameForMime} from "./projectFileOrganizationContract";
export const MULTIPART_PART_ENVELOPE=PRIVATE_ORIGINAL_PART_BYTES;
export const MULTIPART_MAX_BYTES=MULTIPART_PART_ENVELOPE*PRIVATE_ORIGINAL_MAX_PARTS;
export const BOUNDED_ORIGINAL_BYTES=PROJECT_FILE_MAX_BYTES;
export function multipartOriginalMime(name:string,size:number):string|null {
 if(!Number.isSafeInteger(size)||size<1||size>MULTIPART_MAX_BYTES)return null;
 for(const mime of ["image/png","image/jpeg","image/webp","video/mp4"])if(isProjectAssetNameForMime(name,mime))return mime;
 const mime=projectFileMimeForName(name);
 return mime&&(!isWebsiteLibraryFileMime(mime)||size<=BOUNDED_ORIGINAL_BYTES)&&isProjectAssetNameForMime(name,mime)?mime:null;
}

export function largeOriginalMime(name:string,size:number):string|null {return size>BOUNDED_ORIGINAL_BYTES?multipartOriginalMime(name,size):null;}
