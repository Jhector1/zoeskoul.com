import "server-only";
import type {R2MultipartIdentity} from "@zoeskoul/build-application";
export type CompletedOriginalPurgePort={
 isUploadAbsent(id:R2MultipartIdentity):Promise<boolean>;
 recoverStartedUpload(input:{key:string;writeId:string;byteLength:number}):Promise<R2MultipartIdentity|null>;
 committedIdentity(id:R2MultipartIdentity):Promise<"matching"|"absent"|"different">;
 removeNative(key:string):Promise<void>;
};
/** Already-completed originals must not have any open multipart upload. A
 * lost DELETE response retains the claim and charge until verified absence. */
export async function verifyCompletedOriginalPurge(id:R2MultipartIdentity,port:CompletedOriginalPurgePort,check:()=>Promise<void>){
 const noUpload=async()=>{
  await check();
  if(!await port.isUploadAbsent(id)||await port.recoverStartedUpload({key:id.key,writeId:id.writeId,byteLength:id.byteLength})!==null)throw Error("BUILD_MEDIA_PURGE_UNVERIFIED");
 };
 await noUpload();
 const before=await port.committedIdentity(id);
 if(before==="different")throw Error("BUILD_MEDIA_PURGE_UNVERIFIED");
 if(before==="matching"){await check();await port.removeNative(id.key);}
 if(await port.committedIdentity(id)!=="absent")throw Error("BUILD_MEDIA_PURGE_UNVERIFIED");
 await noUpload();await check();
}
