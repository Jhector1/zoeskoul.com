import "server-only";
import {createHash} from "node:crypto";
import {mkdtemp,open,unlink,rmdir,rm,type FileHandle} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {ZOEBUILD_MEDIA_LIMITS} from "@zoeskoul/build-application";
import {ZOEBUILD_PROJECT_LIMITS} from "@zoeskoul/build-executor-contracts";
import {MediaHttpError,privateMediaResponseShape,type PrivateMediaResponseInput} from "./privateMediaTransport";
import {validateServerVerifiedBinaryAsset,type ManagedBinaryScope,type ServerVerifiedBinaryAsset} from "./managedBinaryRevision";

type ChunkReader=(key:string,signal:AbortSignal)=>AsyncIterable<Uint8Array>;
const limits=ZOEBUILD_MEDIA_LIMITS;
const integrity=()=>new MediaHttpError(503,"BUILD_MEDIA_OBJECT_INTEGRITY_FAILURE");
let active=0;

/** Authorize the binding before calling this function. Verify the complete
 * immutable object incrementally; spool ONLY the requested bytes to an
 * unlinked private temporary file. Never send unverified bytes to a browser.
 * No persistent disk cache, public URLs, arbitrary keys or full-object RAM
 * buffer. In particular a suffix range still verifies the entire original.
 * The slot covers verification AND response consumption. */
export async function verifiedSourceMediaResponse(req:Request,input:PrivateMediaResponseInput,scope:ManagedBinaryScope,asset:ServerVerifiedBinaryAsset,readChunks:ChunkReader,deliverySignal?:AbortSignal):Promise<Response>{
  const verified=validateServerVerifiedBinaryAsset(asset,scope);
  if(input.byteLength!==verified.byteLength||input.mimeType!==verified.mimeType||input.byteLength>ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes)throw integrity();
  const shape=privateMediaResponseShape(req,input,true);
  const headers=new Headers();for(const [key,value] of Object.entries(shape.headers))if(value!==undefined)headers.set(key,value);
  if(shape.status===416)return new Response(null,{status:416,headers});
  if(active>=limits.sourceMediaConcurrentReads)throw new MediaHttpError(503,"BUILD_MEDIA_DELIVERY_BUSY");
  const signal=AbortSignal.any([req.signal,AbortSignal.timeout(limits.sourceMediaDeadlineMs),...(deliverySignal?[deliverySignal]:[])]);
  signal.throwIfAborted();active++;
  let handle:FileHandle|undefined,dir:string|undefined,disposed=false;
  // Start cleanup after setup/verification or when the returned body is closed.
  // Keep the slot until the file descriptor is actually closed.
  let cleanup:Promise<void>|undefined;
  function dispose(){
    if(cleanup)return cleanup;
    disposed=true;signal.removeEventListener("abort",onAbort);
    cleanup=(async()=>{try{await handle?.close();}finally{try{if(dir)await rm(dir,{recursive:true,force:true});}finally{active--;}}})();
    return cleanup;
  }
  let controller:ReadableStreamDefaultController<Uint8Array>|undefined;
  function onAbort(){try{controller?.error(new Error("BUILD_MEDIA_DELIVERY_ABORTED"));}catch{/* already closed */}void dispose().catch(()=>{});}
  try{
    if(req.method!=="HEAD"){
      dir=await mkdtemp(join(tmpdir(),"zoebuild-source-media-"));
      const file=join(dir,"verified");handle=await open(file,"wx+",0o600);
      // POSIX: the descriptor owns the temporary bytes even if the process dies.
      await unlink(file);await rmdir(dir);dir=undefined;
    }
    const hash=createHash("sha256");let total=0,written=0;
    for await(const chunk of readChunks(verified.objectKey,signal)){
      signal.throwIfAborted();
      if(!(chunk instanceof Uint8Array)||total+chunk.byteLength>verified.byteLength)throw integrity();
      hash.update(chunk);
      if(handle){
        const from=Math.max(0,shape.start-total),to=Math.min(chunk.byteLength,shape.end+1-total);
        if(to>from){let offset=from;while(offset<to){signal.throwIfAborted();const result=await handle.write(chunk,offset,to-offset,written);if(result.bytesWritten<1)throw integrity();offset+=result.bytesWritten;written+=result.bytesWritten;}}
      }
      total+=chunk.byteLength;
    }
    signal.throwIfAborted();
    if(total!==verified.byteLength||hash.digest("hex")!==verified.sha256)throw integrity();
    if(req.method==="HEAD"){await dispose();return new Response(null,{status:shape.status,headers});}
    if(!handle||written!==shape.end-shape.start+1)throw integrity();
    const verifiedFile=handle;let offset=0;
    const body=new ReadableStream<Uint8Array>({
      start(c){controller=c;},
      async pull(c){
        if(disposed)return;
        try{
          signal.throwIfAborted();
          const buffer=new Uint8Array(Math.min(limits.sourceMediaChunkBytes,written-offset));
          const {bytesRead}=await verifiedFile.read(buffer,0,buffer.length,offset);
          if(disposed)return;signal.throwIfAborted();
          if(bytesRead!==buffer.length)throw integrity();
          offset+=bytesRead;c.enqueue(buffer);
          if(offset===written){c.close();await dispose();}
        }catch(error){if(!disposed){c.error(error);await dispose();}}
      },
      async cancel(){await dispose();},
    },{highWaterMark:0});
    signal.addEventListener("abort",onAbort,{once:true});
    if(signal.aborted)onAbort();
    return new Response(body,{status:shape.status,headers});
  }catch(error){await dispose();throw error;}
}
