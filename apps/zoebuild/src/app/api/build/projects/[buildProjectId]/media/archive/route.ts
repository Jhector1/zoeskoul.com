import {enforceSameOriginPost} from "@zoeskoul/platform-server/http";
import {rateLimit} from "@zoeskoul/platform-server/security/ratelimit";
import {readPrivateBuildMedia} from "@zoeskoul/build-application";
import {handleMediaError,MediaHttpError,requirePrivateMediaProject} from "@/lib/build/privateBuildMediaHttp";
import {createProjectArchive} from "@/lib/build/projectFileArchive";
import {planOwnedProjectArchive} from "@/lib/build/ownedProjectFileArchive";
import {readOwnedMultipartResponse} from "@/lib/build/ownedMultipartDelivery";
import {createZoeBuildPrivateR2ObjectStore} from "@/lib/build/cloudflareR2MediaServer";
export const runtime="nodejs";
export const dynamic="force-dynamic";
async function selection(req:Request){
 const limit=128*1024,declared=req.headers.get("content-length");
 if(!/^application\/x-www-form-urlencoded(?:;|$)/i.test(req.headers.get("content-type")??""))throw new MediaHttpError(400,"BUILD_PROJECT_FILE_INVALID");
 if(declared!==null&&(!/^\d+$/.test(declared)||Number(declared)>limit))throw new MediaHttpError(413,"BUILD_MEDIA_REQUEST_TOO_LARGE");
 const reader=req.body?.getReader();if(!reader)throw new MediaHttpError(400,"BUILD_PROJECT_FILE_INVALID");
 try{let size=0;const chunks:Uint8Array[]=[];while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>limit)throw new MediaHttpError(413,"BUILD_MEDIA_REQUEST_TOO_LARGE");chunks.push(value);}
 const params=new URLSearchParams(Buffer.concat(chunks).toString("utf8"));if([...params.keys()].length!==1||!params.has("selection"))throw new MediaHttpError(400,"BUILD_PROJECT_FILE_INVALID");
 try{return JSON.parse(params.get("selection")!);}catch{throw new MediaHttpError(400,"BUILD_PROJECT_FILE_INVALID");}
 }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
export async function POST(req:Request,ctx:{params:Promise<{buildProjectId:string}>}){
 const requestId=crypto.randomUUID();try{
  if(!enforceSameOriginPost(req))throw new MediaHttpError(403,"BUILD_FORBIDDEN");
  const {buildProjectId}=await ctx.params,{scope,bound,userId}=await requirePrivateMediaProject(req,buildProjectId);
  const budget=await rateLimit(`zoebuild-file-archive:${userId}:${scope.buildProjectId}`,{bucket:"zoebuild-file-archive",limit:20,window:"1 h"}).catch(()=>null);
  if(!budget)throw new MediaHttpError(503,"BUILD_MEDIA_RATE_LIMIT_UNAVAILABLE");if(!budget.ok)throw new MediaHttpError(429,"BUILD_MEDIA_RATE_LIMITED");
  const entries=await planOwnedProjectArchive(scope,await selection(req));
  const stream=createProjectArchive(entries,async function*(entry,signal){
   signal.throwIfAborted();const assetId=entry.assetId!;
   const asset=await bound.catalog.find(scope,assetId);
   if(!asset||asset.visibility!=="private"||asset.byteLength!==entry.byteLength)throw Error("BUILD_PROJECT_ARCHIVE_INTEGRITY");
   const verified=asset.origin==="uploaded"?await readOwnedMultipartResponse(new Request(req.url,{signal}),asset,{mimeType:asset.mimeType,filenameStem:asset.id,requestId,originalFileName:asset.kind==="file"?asset.originalFileName:undefined}):null;
   if(verified){if(!verified.ok||!verified.body)throw Error("BUILD_PROJECT_ARCHIVE_INTEGRITY");const reader=verified.body.getReader();try{while(true){signal.throwIfAborted();const next=await reader.read();if(next.done)break;yield next.value;}}finally{await reader.cancel().catch(()=>{});reader.releaseLock();}return;}
   const original=await readPrivateBuildMedia({actorUserId:userId,buildProjectId:scope.buildProjectId,ownership:bound.ownership,assetId,catalog:bound.catalog,store:createZoeBuildPrivateR2ObjectStore()});
   if(!original)throw Error("BUILD_PROJECT_ARCHIVE_INTEGRITY");signal.throwIfAborted();yield original.bytes;
  },req.signal);
  return new Response(stream,{headers:{"Content-Type":"application/zip","Content-Disposition":'attachment; filename="project-files.zip"',"Cache-Control":"private, no-store, max-age=0","X-Content-Type-Options":"nosniff","Content-Security-Policy":"default-src 'none'; sandbox","X-Request-Id":requestId}});
 }catch(error){return handleMediaError(requestId,error);}
}
