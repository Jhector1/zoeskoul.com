import "server-only";
import {createHash} from "node:crypto";
import {mkdtemp,open,rm,statfs,unlink,rmdir,access} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {assertBuildMediaImageSignature,R2_ORIGINAL_RANGE_BYTES} from "@zoeskoul/build-application";
import {inspectPrivateOriginalRaster} from "./privateRasterInspection";
import {MediaHttpError} from "./privateMediaTransport";

const SCRATCH_HEADROOM=256n*1024n*1024n;
/** Stage only one range at a time on private worker scratch. Verify the exact
 * bytes passed to the shared original inspector. Scratch exhaustion and transport errors
 * are retryable, never evidence of an invalid original. No R2 deletion here. */
export async function inspectMultipartRaster(input:{byteLength:number;sha256:string;mimeType:string},read:(start:number,end:number)=>Promise<Uint8Array>,scratchRoot=tmpdir()){
 if(!Number.isSafeInteger(input.byteLength)||input.byteLength<1||!/^[a-f0-9]{64}$/.test(input.sha256))throw Error("BUILD_MEDIA_MULTIPART_RASTER_IDENTITY_INVALID");
 const requireSpace=async(remaining:number)=>{
  const disk=await statfs(scratchRoot,{bigint:true});
  if(disk.bavail*disk.bsize<BigInt(remaining)+SCRATCH_HEADROOM)throw new MediaHttpError(503,"BUILD_MEDIA_RASTER_SCRATCH_UNAVAILABLE");
 };
 await requireSpace(input.byteLength);
 const dir=await mkdtemp(join(scratchRoot,"zoe-original-raster-"));
 let named=true;
 try{
  const file=join(dir,"original");const handle=await open(file,"wx+",0o600);const digest=createHash("sha256");
  try{
   // Linux workers can reopen their still-live anonymous inode via procfs.
   // Unlink before receiving bytes: SIGKILL cannot strand a named original.
   // Other platforms retain the normal private-directory cleanup path.
   const decoderPath=process.platform==="linux"?`/proc/self/fd/${handle.fd}`:file;
   if(process.platform==="linux"){
    await unlink(file);await rmdir(dir);named=false;
    await access(decoderPath);
   }
   for(let start=0;start<input.byteLength;start+=R2_ORIGINAL_RANGE_BYTES){
    await requireSpace(input.byteLength-start);
    const end=Math.min(input.byteLength,start+R2_ORIGINAL_RANGE_BYTES)-1;
    const bytes=await read(start,end);
    if(!(bytes instanceof Uint8Array)||bytes.byteLength!==end-start+1)throw Error("BUILD_MEDIA_MULTIPART_LENGTH_MISMATCH");
    if(start===0)assertBuildMediaImageSignature(bytes,input.mimeType);
    digest.update(bytes);
    for(let offset=0;offset<bytes.length;){
     const {bytesWritten}=await handle.write(bytes,offset,bytes.length-offset,start+offset);
     if(bytesWritten<1)throw Error("BUILD_MEDIA_RASTER_SCRATCH_UNAVAILABLE");offset+=bytesWritten;
    }
   }
   if(digest.digest("hex")!==input.sha256)throw Error("BUILD_MEDIA_MULTIPART_DIGEST_MISMATCH");
   const image=await inspectPrivateOriginalRaster(decoderPath,input.mimeType);
   return {width:image.width,height:image.height,durationMs:null};
  }finally{await handle.close();}
 }finally{if(named)await rm(dir,{recursive:true,force:true});}
}
