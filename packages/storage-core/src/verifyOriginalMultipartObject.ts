
import {createHash} from "node:crypto";
import {planR2Multipart,R2_ORIGINAL_RANGE_BYTES,type R2MultipartIdentity,type R2MultipartPart} from "./cloudflareR2ObjectStore";
import type {createCloudflareR2OriginalMultipartStore} from "./cloudflareR2ObjectStore";

import {MediaHttpError} from "./error";

/** Both local and delegated completion use the same uncertain-response reconciliation. */
export async function reconcileOriginalMultipartCommit(store:Pick<ReturnType<typeof createCloudflareR2OriginalMultipartStore>,"committedIdentity"|"complete">,id:R2MultipartIdentity,parts:readonly R2MultipartPart[],check:()=>Promise<void>){
 await check();
 let remote=await store.committedIdentity(id);
 if(remote==="absent"){
  await check();
  try{await store.complete(id,parts);}catch(error){
   if(await store.committedIdentity(id)!=="matching")throw error;
  }
  remote=await store.committedIdentity(id);
 }
 if(remote!=="matching")throw new MediaHttpError(503,"BUILD_MEDIA_MULTIPART_RECONCILIATION_REQUIRED");
 await check();
}

type ReadPort=Pick<ReturnType<typeof createCloudflareR2OriginalMultipartStore>,"committedIdentity"|"readRange">;
/** The caller must already own a durable reservation and exact original-object
 * identity. Neither multipart ETags nor HEAD metadata alone establish SHA256.
 * Read the immutable object in bounded ranges before any catalog promotion. */
export async function verifyOriginalMultipartObject(store:ReadPort,id:R2MultipartIdentity,check:()=>Promise<void>=async()=>{}):Promise<Readonly<{byteLength:number;sha256:string}>>{
  planR2Multipart(id.byteLength);
  const digest=id.key.split("/").at(-1);
  if(!digest||!/^[a-f0-9]{64}$/.test(digest))throw Error("BUILD_MEDIA_MULTIPART_DIGEST_INVALID");
  await check();
  if(await store.committedIdentity(id)!=="matching")throw Error("BUILD_MEDIA_MULTIPART_COMMIT_UNVERIFIED");
  const hash=createHash("sha256");
  for(let start=0;start<id.byteLength;start+=R2_ORIGINAL_RANGE_BYTES){
    const end=Math.min(id.byteLength,start+R2_ORIGINAL_RANGE_BYTES)-1;
    await check();
    const bytes=await store.readRange({key:id.key,writeId:id.writeId,byteLength:id.byteLength,start,end});
    if(!(bytes instanceof Uint8Array)||bytes.byteLength!==end-start+1)throw Error("BUILD_MEDIA_MULTIPART_LENGTH_MISMATCH");
    hash.update(bytes);
  }
  const sha256=hash.digest("hex");
  if(sha256!==digest)throw Error("BUILD_MEDIA_MULTIPART_DIGEST_MISMATCH");
  if(await store.committedIdentity(id)!=="matching")throw Error("BUILD_MEDIA_MULTIPART_COMMIT_UNVERIFIED");
  await check();
  return {byteLength:id.byteLength,sha256};
}
