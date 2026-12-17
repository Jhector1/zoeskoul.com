import "server-only";
import {Buffer} from "node:buffer";
import {ZoeMediaProviderError, type ZoeMediaGenerationProvider, type ZoeMediaProviderResult,
  type ZoeVideoGenerationRequest} from "./zoeMediaGenerationProvider";

// Transport allowlist only; not customer-credit or production approval.
export const ZOE_GEMINI_VIDEO_MODEL = "gemini-omni-1.2-flash";
export const ZOE_VIDEO_MAX_BYTES = 20 * 1024 * 1024;
const MAX_REFERENCE_BYTES = 5 * 1024 * 1024;
// Stored interaction GET can echo the original reference as well as the output.
const MAX_JSON_BYTES = Math.ceil(ZOE_VIDEO_MAX_BYTES / 3) * 4 +
  Math.ceil(MAX_REFERENCE_BYTES / 3) * 4 + 256 * 1024;
const ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/interactions";
const ID = /^v1_[A-Za-z0-9_-]{1,197}$/;
function badRequest():never {throw new ZoeMediaProviderError("MEDIA_INVALID_REQUEST");}
function badOutput():never {throw new ZoeMediaProviderError("MEDIA_INVALID_OUTPUT");}
function record(value:unknown):Record<string,unknown> {
  if(!value || typeof value!=="object" || Array.isArray(value))return badOutput();
  return value as Record<string,unknown>;
}
async function readBounded(response:Response,maxBytes:number):Promise<Buffer> {
  const length=response.headers.get("content-length");
  if(!response.body || (length!==null && (!/^\d+$/.test(length) || Number(length)>maxBytes))) {
    await response.body?.cancel().catch(()=>undefined);return badOutput();
  }
  const reader=response.body.getReader();const chunks:Uint8Array[]=[];let total=0;
  try {
    for(;;){const item=await reader.read();if(item.done)break;
      total+=item.value.byteLength;if(total>maxBytes)return badOutput();chunks.push(item.value);}
    return Buffer.concat(chunks,total);
  } finally {await reader.cancel().catch(()=>undefined);reader.releaseLock();}
}
async function readJson(response:Response):Promise<Record<string,unknown>> {
  const bytes=await readBounded(response,MAX_JSON_BYTES);
  let value:unknown;
  try {value=JSON.parse(bytes.toString("utf8"));}catch{return badOutput();}
  return record(value);
}
// Reconstruct the URL rather than trusting arbitrary output URLs or query parameters.
function videoDownloadUrl(uri:unknown):string {
  if(typeof uri!=="string")return badOutput();
  const match=/^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/files\/([a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?)(?::download(?:\?alt=media)?)?$/.exec(uri);
  if(!match || match[0]!==uri)return badOutput();
  return `https://generativelanguage.googleapis.com/v1beta/files/${match[1]}:download?alt=media`;
}
function inputFor(request:ZoeVideoGenerationRequest):unknown {
  if(!request || request.kind!=="video" || typeof request.prompt!=="string" ||
    !request.prompt.trim() || request.prompt.length>4000 ||
    !["16:9","9:16"].includes(request.aspectRatio) || ![5,10].includes(request.durationSeconds) ||
    (request.resolution!=="720p"&&request.resolution!=="360p"))return badRequest();
  if(!request.reference)return request.prompt.trim();
  const {mimeType,bytes}=request.reference;
  if(!(bytes instanceof Uint8Array) || bytes.length<12 || bytes.length>MAX_REFERENCE_BYTES)return badRequest();
  const b=Buffer.from(bytes);
  const png=mimeType==="image/png" && b.length>=33 && b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])) && b.readUInt32BE(8)===13 && b.toString("ascii",12,16)==="IHDR";
  const jpeg=mimeType==="image/jpeg" && b[0]===255 && b[1]===216 && b[2]===255;
  const webp=mimeType==="image/webp" && b.toString("ascii",0,4)==="RIFF" && b.toString("ascii",8,12)==="WEBP";
  if(!png && !jpeg && !webp)return badRequest();
  return [{type:"image",mime_type:mimeType,data:b.toString("base64")},{type:"text",text:request.prompt.trim()}];
}
function statusOf(payload:Record<string,unknown>,expectedId?:string) {
  if(typeof payload.id!=="string" || !ID.test(payload.id) || (expectedId!==undefined && payload.id!==expectedId) ||
    payload.model!==ZOE_GEMINI_VIDEO_MODEL || payload.object!=="interaction")return badOutput();
  const id=payload.id;
  if(payload.status==="in_progress" || payload.status==="completed")return {id,status:payload.status} as const;
  if(payload.status==="failed" || payload.status==="cancelled")return {id,status:payload.status} as const;
  return badOutput();
}
function terminalFailure(status:"failed"|"cancelled",id:string,payload:Record<string,unknown>):ZoeMediaProviderResult {
  if(status==="cancelled")return {state:"failed",reason:"provider_cancelled",providerJobId:id};
  // Interactions expose errors (plural). Only exact allowlisted codes cross the boundary.
  const codes=new Set(Array.isArray(payload.errors)?payload.errors.slice(0,32).map(e=>
    e && typeof e==="object" && !Array.isArray(e)?(e as Record<string,unknown>).code:undefined):[]);
  const reason=codes.has("RESOURCE_EXHAUSTED")?"resource_exhausted":codes.has("PERMISSION_DENIED")?"permission_denied":
    codes.has("INVALID_ARGUMENT")?"invalid_request":codes.has("UNAVAILABLE")?"provider_unavailable":"provider_failed";
  return {state:"failed",reason,providerJobId:id};
}
async function videoOf(payload:Record<string,unknown>,download:(url:string)=>Promise<Buffer>):Promise<ZoeMediaProviderResult> {
  if(!Array.isArray(payload.steps))return badOutput();
  const videos:Record<string,unknown>[]=[];
  for(const value of payload.steps){const step=record(value);
    if(step.type!=="model_output")continue;
    if(!Array.isArray(step.content))return badOutput();
    for(const part of step.content){const content=record(part);if(content.type==="video")videos.push(content);}}
  if(videos.length!==1)return badOutput();
  const video=videos[0]!;const data=video.data;
  if(video.mime_type!=="video/mp4")return badOutput();
  let bytes:Buffer;
  if(data!==undefined){
    if(typeof data!=="string" || !data.length || data.length>Math.ceil(ZOE_VIDEO_MAX_BYTES/3)*4 ||
      data.length%4!==0 || /[^A-Za-z0-9+/=]/.test(data))return badOutput();
    bytes=Buffer.from(data,"base64");
    if(bytes.toString("base64")!==data)return badOutput();
  }else{
    bytes=await download(videoDownloadUrl(video.uri));
  }
  if(bytes.length<16 || bytes.length>ZOE_VIDEO_MAX_BYTES || bytes.toString("ascii",4,8)!=="ftyp" ||
    bytes.readUInt32BE(0)<16 || bytes.readUInt32BE(0)>bytes.length)return badOutput();
  // Only a container signature check. A trusted media inspector must validate
  // tracks, codecs, dimensions, duration, and integrity before catalog commit.
  return {state:"completed",media:{mimeType:"video/mp4",bytes},usage:payload.usage};
}

/** Server transport only. Never expose this as a direct browser API. A caller
 * MUST durably claim a paid attempt before start and persist the returned ID
 * before polling. No automatic POST retries, even after timeout. */
export function createZoeGeminiVideoProvider(config:Readonly<{apiKey:string;model:string;fetchImpl?:typeof fetch}>):ZoeMediaGenerationProvider<ZoeVideoGenerationRequest> & {
  /** Operator evidence only: one existing interaction GET, no media download or dispatch. */
  inspectCompletedUsage(providerJobId:string,signal?:AbortSignal):Promise<unknown>;
} {
  if(typeof config.apiKey!=="string" || !config.apiKey.trim() || /[\r\n]/.test(config.apiKey) || config.model!==ZOE_GEMINI_VIDEO_MODEL)
    throw new ZoeMediaProviderError("MEDIA_PROVIDER_NOT_CONFIGURED");
  const transport=config.fetchImpl??fetch;
  async function call(url:string,method:"POST"|"GET",body:unknown,signal?:AbortSignal) {
    if(signal?.aborted)return badRequest();
    const timeout=AbortSignal.timeout(60_000);
    try {
      const response=await transport(url,{method,headers:{"x-goog-api-key":config.apiKey,"Content-Type":"application/json","Api-Revision":"2026-05-20"},
        ...(method==="POST"?{body:JSON.stringify(body)}:{}),redirect:"error",cache:"no-store",signal:signal?AbortSignal.any([signal,timeout]):timeout});
      if(!response.ok){await response.body?.cancel().catch(()=>undefined);
        throw new ZoeMediaProviderError(response.status>=400 && response.status<500 && response.status!==408 && response.status!==429?"MEDIA_PROVIDER_REJECTED":"MEDIA_PROVIDER_OUTCOME_UNKNOWN");}
      return await readJson(response);
    }catch(error){if(error instanceof ZoeMediaProviderError)throw error;
      throw new ZoeMediaProviderError("MEDIA_PROVIDER_OUTCOME_UNKNOWN");}
  }
  async function download(url:string,signal?:AbortSignal):Promise<Buffer> {
    if(signal?.aborted)return badRequest();
    const timeout=AbortSignal.timeout(60_000);
    try {
      const response=await transport(url,{method:"GET",headers:{"x-goog-api-key":config.apiKey,Accept:"video/mp4, application/octet-stream"},
        redirect:"error",cache:"no-store",signal:signal?AbortSignal.any([signal,timeout]):timeout});
      if(!response.ok || response.status!==200){await response.body?.cancel().catch(()=>undefined);
        throw new ZoeMediaProviderError("MEDIA_PROVIDER_OUTCOME_UNKNOWN");}
      const mime=response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
      if(mime!=="video/mp4" && mime!=="application/octet-stream"){
        await response.body?.cancel().catch(()=>undefined);return badOutput();}
      return await readBounded(response,ZOE_VIDEO_MAX_BYTES);
    }catch(error){if(error instanceof ZoeMediaProviderError)throw error;
      throw new ZoeMediaProviderError("MEDIA_PROVIDER_OUTCOME_UNKNOWN");}
  }
  return {providerId:"gemini",model:config.model,
    async inspectCompletedUsage(providerJobId,signal){
      if(typeof providerJobId!=="string"||!ID.test(providerJobId))return badRequest();
      const payload=await call(`${ENDPOINT}/${encodeURIComponent(providerJobId)}`,"GET",null,signal);
      if(statusOf(payload,providerJobId).status!=="completed")return badOutput();
      return payload.usage;
    },
    async start(request,signal){
      const input=inputFor(request);
      const payload=await call(ENDPOINT,"POST",{model:config.model,input,background:true,store:true,
        response_format:{type:"video",aspect_ratio:request.aspectRatio,duration:`${request.durationSeconds}s`,resolution:request.resolution,delivery:"uri"}},signal);
      const {id,status}=statusOf(payload);
      if(status==="failed" || status==="cancelled")return terminalFailure(status,id,payload);
      // Even a completed create is recovered by GET after the durable ID write.
      return {state:"pending",providerJobId:id};
    },
    async poll(providerJobId,signal,onCompleted){
      if(typeof providerJobId!=="string" || !ID.test(providerJobId))return badRequest();
      const payload=await call(`${ENDPOINT}/${encodeURIComponent(providerJobId)}`,"GET",null,signal);
      const {status}=statusOf(payload,providerJobId);
      if(status==="in_progress")return {state:"pending",providerJobId};
      if(status==="failed" || status==="cancelled")return terminalFailure(status,providerJobId,payload);
      await onCompleted?.();
      const result=await videoOf(payload,url=>download(url,signal));
      // statusOf already checked the returned interaction ID and pinned model.
      return result.state==="completed" ? {...result,providerEvidence:{provider:"gemini",model:config.model,responseId:providerJobId}} : result;
    }};
}
