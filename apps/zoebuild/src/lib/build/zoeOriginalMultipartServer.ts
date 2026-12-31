import "server-only";
import {completeOriginal,remoteOriginalInspection,startOriginal,uploadOriginalPart} from "@zoeskoul/storage-client/client";
import {createHash} from "node:crypto";
import {inspectPrivateProjectFile,isWebsiteLibraryFileMime,PROJECT_FILE_MAX_BYTES,BuildMediaStorageError,assertBuildMediaImageSignature,BUILD_MEDIA_LIMITS,R2_ORIGINAL_RANGE_BYTES} from "@zoeskoul/build-application";
import {createZoeBuildOriginalMultipartStore} from "./cloudflareR2MediaServer";
import {createDurableOriginalMultipart,type MultipartScope} from "./durableOriginalMultipart";
import {createPrismaOriginalMultipartJournal,promoteInspectedOriginalMultipart} from "./prismaOriginalMultipartJournal";
import {inspectPrivateMp4} from "./privateMp4Inspector";
import {inspectPrivateOriginalRaster} from "./privateRasterInspection";
import {inspectMultipartRaster} from "./privateMultipartRaster";
import {inspectLargeOriginalMultipart} from "./inspectOriginalMultipart";
import {verifyOriginalMultipartObject} from "./verifyOriginalMultipartObject";
import {MediaHttpError} from "./privateMediaTransport";
import {inspectWebsiteLibraryFile} from "./inspectWebsiteLibraryFile";

/** Internal composition only. No HTTP/browser feature activation in this patch. */
export function createOwnedOriginalMultipartService(){
 const journal=createPrismaOriginalMultipartJournal();
 if(process.env.ZOESTORAGE_INTERNAL_URL===undefined)return createDurableOriginalMultipart(journal,createZoeBuildOriginalMultipartStore());
 return createDurableOriginalMultipart(journal,undefined,undefined,(scope,assetId,id)=>
   completeOriginal({...scope,assetId,writeId:id.writeId,uploadId:id.uploadId,sha256:id.key.split("/").at(-1)!,byteLength:id.byteLength}),{
   start:(s,recover)=>startOriginal({...s.scope,assetId:s.assetId,writeId:s.writeId,sha256:s.sha256,byteLength:s.byteLength,operation:recover?"recover":"begin"}),
   part:(s,id,partNumber,bytes,digest)=>uploadOriginalPart({...s.scope,assetId:s.assetId,writeId:id.writeId,uploadId:id.uploadId,sha256:s.sha256,byteLength:id.byteLength,partNumber,partBytes:bytes.byteLength,partDigest:digest},bytes),
 });
}

/** Reuse existing bounded format inspectors for small verified multipart objects.
 * Large supported originals use range-aware inspection; no account-sized buffer. */
export async function promoteOwnedBoundedOriginalMultipart(scope:MultipartScope,assetId:string,check:()=>Promise<void>=async()=>{}){
 await check();
 const journal=createPrismaOriginalMultipartJournal();
 const s=await journal.withLocked(scope,assetId,async tx=>tx.session);
 if((s.phase!=="verified"&&s.phase!=="ready")||!s.uploadId)throw new MediaHttpError(409,"BUILD_MEDIA_MULTIPART_CONFLICT");
 const identity={key:s.key,writeId:s.writeId,uploadId:s.uploadId,byteLength:s.byteLength};
 // Metadata and the final source-linked promotion stay product-local. The
 // immutable inspection bytes use the same authority as completion verification.
 const store=process.env.ZOESTORAGE_INTERNAL_URL===undefined?createZoeBuildOriginalMultipartStore():
  remoteOriginalInspection({...scope,assetId,writeId:s.writeId,uploadId:s.uploadId,sha256:s.sha256,byteLength:s.byteLength});
 if(isWebsiteLibraryFileMime(s.mimeType)&&(s.kind!=="file"||s.byteLength>PROJECT_FILE_MAX_BYTES))throw new BuildMediaStorageError("BUILD_PROJECT_FILE_INVALID");
 if(s.byteLength>BUILD_MEDIA_LIMITS.imageBytes){
  const read=async(start:number,end:number)=>{await check();return store.readRange({key:s.key,writeId:s.writeId,byteLength:s.byteLength,start,end});};
  if(await store.committedIdentity(identity)!=="matching")throw new MediaHttpError(409,"BUILD_MEDIA_MULTIPART_CONFLICT");
  const metadata=s.kind==="image"?await inspectMultipartRaster(s,read):await (async()=>{await verifyOriginalMultipartObject(store,identity,check);return inspectLargeOriginalMultipart(s,read);})();
  if(await store.committedIdentity(identity)!=="matching")throw new MediaHttpError(409,"BUILD_MEDIA_MULTIPART_CONFLICT");
  await check();
  return promoteInspectedOriginalMultipart(scope,assetId,metadata);
 }
 // Re-verify on readback before format inspection; the same immutable identity
 // is required on every range. Only the small existing decoder envelope is used.
 if(await store.committedIdentity(identity)!=="matching")throw new MediaHttpError(409,"BUILD_MEDIA_MULTIPART_CONFLICT");
 const bytes=new Uint8Array(s.byteLength);
 for(let start=0;start<s.byteLength;start+=R2_ORIGINAL_RANGE_BYTES){
  const end=Math.min(s.byteLength,start+R2_ORIGINAL_RANGE_BYTES)-1;
  await check();
  bytes.set(await store.readRange({key:s.key,writeId:s.writeId,byteLength:s.byteLength,start,end}),start);
 }
 if(await store.committedIdentity(identity)!=="matching")throw new MediaHttpError(409,"BUILD_MEDIA_MULTIPART_CONFLICT");
 if(createHash("sha256").update(bytes).digest("hex")!==s.sha256)throw Error("BUILD_MEDIA_MULTIPART_DIGEST_MISMATCH");
 let metadata:{width:number|null;height:number|null;durationMs:number|null};
 if(s.kind==="file"){await inspectPrivateProjectFile(bytes,s.name,s.mimeType,inspectWebsiteLibraryFile);metadata={width:null,height:null,durationMs:null};}
 else if(s.kind==="video"){const video=inspectPrivateMp4(bytes,"uploaded");metadata={width:video.width,height:video.height,durationMs:video.durationMs};}
 else{assertBuildMediaImageSignature(bytes,s.mimeType);const image=await inspectPrivateOriginalRaster(Buffer.from(bytes),s.mimeType);metadata={width:image.width,height:image.height,durationMs:null};}
 await check();
 return promoteInspectedOriginalMultipart(scope,assetId,metadata);
}
