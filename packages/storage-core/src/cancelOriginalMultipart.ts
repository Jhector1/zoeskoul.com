import type {MultipartSession} from "./durableOriginalMultipart";
import type {R2MultipartIdentity} from "./cloudflareR2ObjectStore";
export interface OriginalMultipartCancellationPort{
 abort(id:R2MultipartIdentity):Promise<void>;
 isUploadAbsent(id:R2MultipartIdentity):Promise<boolean>;
 committedIdentity(id:R2MultipartIdentity):Promise<"matching"|"absent"|"different">;
 removeNative(key:string):Promise<void>;
}
/** The caller holds a durable canceling phase; no complete claim can enter
 * from that phase. The exact known upload and immutable object must both be absent. */
export async function confirmOriginalMultipartCancellation(s:Pick<MultipartSession,"phase"|"key"|"writeId"|"uploadId"|"byteLength">,port:OriginalMultipartCancellationPort,check:()=>Promise<void>=async()=>{}){
 if(s.phase!=="canceling"||!s.uploadId)throw Error("BUILD_MEDIA_MULTIPART_CANCELLATION_INVALID");
 const id={key:s.key,writeId:s.writeId,byteLength:s.byteLength,uploadId:s.uploadId};
 await check();
 await port.abort(id);
 if(!await port.isUploadAbsent(id))throw Error("BUILD_MEDIA_MULTIPART_CANCELLATION_UNVERIFIED");
 const state=await port.committedIdentity(id);
 if(state==="different")throw Error("BUILD_MEDIA_MULTIPART_CANCELLATION_UNVERIFIED");
 if(state==="matching"){await check();await port.removeNative(id.key);}
 if(await port.committedIdentity(id)!=="absent"||!await port.isUploadAbsent(id))throw Error("BUILD_MEDIA_MULTIPART_CANCELLATION_UNVERIFIED");
 await check();
}
