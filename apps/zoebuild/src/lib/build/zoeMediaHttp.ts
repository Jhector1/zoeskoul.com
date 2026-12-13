import "server-only";
import {requirePrivateMediaProject} from "./privateBuildMediaHttp";
import {MediaGenerationError} from "./zoeMediaGeneration";
const MAX_BODY=24*1024;
/** Recovery reads and advances only existing owner-scoped jobs. A start switch,
 * provider API key, or current entitlement is not required to read their status. */
export async function authorizeLocalMediaRecovery(req:Request,buildProjectId:string){
  return requirePrivateMediaProject(req,buildProjectId);
}

export async function readMediaRequestBody(req:Request):Promise<unknown>{
  if(req.headers.get("content-type")?.split(";")[0]!=="application/json" || !req.body)
    throw new MediaGenerationError("MEDIA_INPUT_INVALID",400);
  const reader=req.body.getReader();const chunks:Uint8Array[]=[];let size=0;
  try { for(;;){const item=await reader.read();if(item.done)break;
    size+=item.value.byteLength;if(size>MAX_BODY)throw new MediaGenerationError("MEDIA_INPUT_TOO_LARGE",413);
    chunks.push(item.value);
  } } finally {await reader.cancel().catch(()=>undefined);reader.releaseLock();}
  try{return JSON.parse(Buffer.concat(chunks,size).toString("utf8"));}
  catch{throw new MediaGenerationError("MEDIA_INPUT_INVALID",400);}
}
