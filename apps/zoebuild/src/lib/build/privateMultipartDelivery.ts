import "server-only";
import type {R2MultipartIdentity} from "@zoeskoul/build-application";
import {privateMediaResponseShape,type PrivateMediaResponseInput} from "./privateMediaTransport";
import type {MultipartPart} from "./durableOriginalMultipart";
import {createVerifiedMultipartReader,invalid,type Store} from "@zoeskoul/storage-core/multipartRead";
export {createVerifiedMultipartReader,readVerifiedMultipartPrefix} from "@zoeskoul/storage-core/multipartRead";
export async function privateMultipartBytesResponse(req:Request,input:PrivateMediaResponseInput,id:R2MultipartIdentity,parts:readonly MultipartPart[],store:Store):Promise<Response>{
 if(input.byteLength!==id.byteLength)throw invalid();
 const abort=new AbortController();
 const reader=await createVerifiedMultipartReader(id,parts,store,AbortSignal.any([req.signal,abort.signal]));
 const shape=privateMediaResponseShape(req,input,true),headers=new Headers();
 for(const [k,v] of Object.entries(shape.headers))if(v!==undefined)headers.set(k,v);
 if(req.method==="HEAD"||shape.status===416)return new Response(null,{status:shape.status,headers});
 const iterator=reader.stream(shape.start,shape.end);let canceled=false;
 const body=new ReadableStream<Uint8Array>({
  async pull(controller){try{const next=await iterator.next();if(canceled)return;if(next.done)controller.close();else controller.enqueue(next.value);}catch(error){if(!canceled)controller.error(error);}},
  async cancel(){canceled=true;abort.abort();await iterator.return(undefined);},
 },{highWaterMark:0});
 return new Response(body,{status:shape.status,headers});
}
