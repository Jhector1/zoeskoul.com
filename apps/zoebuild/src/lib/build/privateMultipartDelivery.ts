import "server-only";
import {createHash} from "node:crypto";
import {planR2Multipart,r2MultipartPartBytes,R2_ORIGINAL_RANGE_BYTES,type R2MultipartIdentity} from "@zoeskoul/build-application";
import {privateMediaResponseShape,type PrivateMediaResponseInput} from "./privateMediaTransport";
import type {MultipartPart} from "./durableOriginalMultipart";
import type {createZoeBuildOriginalMultipartStore} from "./cloudflareR2MediaServer";
type Store=Pick<ReturnType<typeof createZoeBuildOriginalMultipartStore>,"committedIdentity"|"readRange">;
const sha=(bytes:Uint8Array)=>createHash("sha256").update(bytes).digest("hex");
const invalid=()=>Error("BUILD_MEDIA_MULTIPART_DELIVERY_INTEGRITY");

/** Verify journal part SHA-256 before releasing any of its requested bytes.
 * One <=16 MiB range buffered at a time. For provider-sized parts larger than
 * the range envelope, retain only per-range digests and re-read the requested
 * slices; each second read must match its first authenticated digest. */
export async function createVerifiedMultipartReader(id:R2MultipartIdentity,parts:readonly MultipartPart[],store:Store,signal?:AbortSignal){
 const plan=planR2Multipart(id.byteLength);
 if(parts.length!==plan.partCount||parts.some((p,i)=>p.partNumber!==i+1||p.byteLength!==r2MultipartPartBytes(plan,i+1)||!p.etag||!/^"[0-9a-f]{32}"$/.test(p.etag)||! /^[a-f0-9]{64}$/.test(p.sha256)))throw invalid();
 if(await store.committedIdentity(id)!=="matching")throw invalid();
 const exact=async(start:number,end:number)=>{
  signal?.throwIfAborted();
  const bytes=await store.readRange({key:id.key,writeId:id.writeId,byteLength:id.byteLength,start,end});
  signal?.throwIfAborted();if(bytes.byteLength!==end-start+1)throw invalid();return bytes;
 };
 async function* stream(startByte:number,endByte:number){
  for(let index=Math.floor(startByte/plan.partBytes);index<=Math.floor(endByte/plan.partBytes);index++){
   const p=parts[index]!,start=index*plan.partBytes,end=start+p.byteLength-1;
   const hash=createHash("sha256"),checks:{start:number;end:number;digest:string}[]=[];
   let only:Uint8Array|undefined;
   for(let offset=start;offset<=end;offset+=R2_ORIGINAL_RANGE_BYTES){
    const last=Math.min(end,offset+R2_ORIGINAL_RANGE_BYTES-1),bytes=await exact(offset,last);
    hash.update(bytes);
    if(p.byteLength<=R2_ORIGINAL_RANGE_BYTES)only=bytes;
    else if(last>=startByte&&offset<=endByte)checks.push({start:offset,end:last,digest:sha(bytes)});
   }
   if(hash.digest("hex")!==p.sha256)throw invalid();
   if(only){yield only.slice(Math.max(startByte,start)-start,Math.min(endByte,end)-start+1);continue;}
   for(const check of checks){
    const bytes=await exact(check.start,check.end);if(sha(bytes)!==check.digest)throw invalid();
    yield bytes.slice(Math.max(startByte,check.start)-check.start,Math.min(endByte,check.end)-check.start+1);
   }
  }
 }
 return {stream(start:number,end:number){
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end<start||end>=id.byteLength)throw invalid();
  return stream(start,end);
 }};
}

/** A bounded internal consumer (e.g. Zoé's text evidence) uses the same
 * verified part reader as HTTP delivery, never the whole original buffer. */
export async function readVerifiedMultipartPrefix(id:R2MultipartIdentity,parts:readonly MultipartPart[],store:Store,maximumBytes:number){
 if(!Number.isSafeInteger(maximumBytes)||maximumBytes<1||maximumBytes>R2_ORIGINAL_RANGE_BYTES)throw invalid();
 const reader=await createVerifiedMultipartReader(id,parts,store);
 const bytes=new Uint8Array(Math.min(id.byteLength,maximumBytes));let offset=0;
 for await(const chunk of reader.stream(0,bytes.length-1)){bytes.set(chunk,offset);offset+=chunk.length;}
 if(offset!==bytes.length)throw invalid();return bytes;
}

export async function privateMultipartBytesResponse(req:Request,input:PrivateMediaResponseInput,id:R2MultipartIdentity,parts:readonly MultipartPart[],store:Store):Promise<Response>{
 if(input.byteLength!==id.byteLength)throw invalid();
 const reader=await createVerifiedMultipartReader(id,parts,store,req.signal);
 const shape=privateMediaResponseShape(req,input,true),headers=new Headers();
 for(const [k,v] of Object.entries(shape.headers))if(v!==undefined)headers.set(k,v);
 if(req.method==="HEAD"||shape.status===416)return new Response(null,{status:shape.status,headers});
 const iterator=reader.stream(shape.start,shape.end);let canceled=false;
 const body=new ReadableStream<Uint8Array>({
  async pull(controller){try{const next=await iterator.next();if(canceled)return;if(next.done)controller.close();else controller.enqueue(next.value);}catch(error){if(!canceled)controller.error(error);}},
  async cancel(){canceled=true;await iterator.return(undefined);},
 },{highWaterMark:0});
 return new Response(body,{status:shape.status,headers});
}
