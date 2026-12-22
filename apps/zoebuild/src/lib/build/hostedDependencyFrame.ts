import { ZOEBUILD_HOSTING_LIMITS } from "@zoeskoul/build-executor-contracts";
/** Streaming framing shared by the existing fenced SSH command and acceptance.
 * Receipt and bundle are independently validated by the destination. */
export type HostedDependencySource = (signal:AbortSignal)=>Promise<Response>;
export async function* frameHostedDependencyStream(frame:Uint8Array,bundleBytes:number,source:HostedDependencySource,signal:AbortSignal):AsyncGenerator<Uint8Array>{
  if(!Number.isSafeInteger(bundleBytes)||bundleBytes<=0||bundleBytes>ZOEBUILD_HOSTING_LIMITS.publicationObjectBytes||frame.byteLength<=bundleBytes||frame.byteLength>bundleBytes+16385)throw new Error("Invalid fenced dependency frame");
  const response=await source(signal);
  if(!response.ok||!response.body||response.headers.get("content-type")!=="application/vnd.zoebuild.dependency-tree-v1"){
    await response.body?.cancel().catch(()=>{});throw new Error("Dependency stream unavailable");
  }
  const reader=response.body.getReader();
  try{
    if(signal.aborted)throw new Error("Dependency stream cancelled");
    yield Buffer.from(`ZBHOST1\n${bundleBytes}\n`);yield frame;
    for(;;){const item=await reader.read();if(item.done)break;if(signal.aborted)throw new Error("Dependency stream cancelled");yield item.value;}
    if(signal.aborted)throw new Error("Dependency stream cancelled");
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
