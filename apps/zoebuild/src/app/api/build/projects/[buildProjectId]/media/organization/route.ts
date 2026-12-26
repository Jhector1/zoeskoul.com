import {enforceSameOriginPost} from "@zoeskoul/platform-server/http";
import {rateLimit} from "@zoeskoul/platform-server/security/ratelimit";
import {handleMediaError,mediaJson,MediaHttpError,requirePrivateMediaProject,requirePrivateMediaReadBudget} from "@/lib/build/privateBuildMediaHttp";
import {listOwnedProjectFolders,listOwnedTrashedProjectFolders,organizeOwnedProjectFile} from "@/lib/build/projectFileOrganization";
export const runtime="nodejs";
export const dynamic="force-dynamic";
type Params={params:Promise<{buildProjectId:string}>};
async function body(req:Request):Promise<unknown>{
 const limit=128*1024,declared=req.headers.get("content-length");
 if(declared!==null&&(!/^\d+$/.test(declared)||Number(declared)>limit))throw new MediaHttpError(413,"BUILD_MEDIA_REQUEST_TOO_LARGE");
 const reader=req.body?.getReader();if(!reader)throw new MediaHttpError(400,"BUILD_PROJECT_FILE_INVALID");
 try{let size=0;const chunks:Uint8Array[]=[];while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>limit)throw new MediaHttpError(413,"BUILD_MEDIA_REQUEST_TOO_LARGE");chunks.push(value);}try{return JSON.parse(Buffer.concat(chunks).toString("utf8"));}catch{throw new MediaHttpError(400,"BUILD_PROJECT_FILE_INVALID");}}
 finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
export async function GET(req:Request,ctx:Params){
 const requestId=crypto.randomUUID();try{
  const {buildProjectId}=await ctx.params;const {scope,userId}=await requirePrivateMediaProject(req,buildProjectId);await requirePrivateMediaReadBudget(userId,scope.buildProjectId);
  const params=new URL(req.url).searchParams;const trash=params.get("trash")==="1";if([...params.keys()].some(k=>k!=="parent"&&k!=="cursor"&&k!=="trash")||params.getAll("parent").length!==1||params.getAll("cursor").length>1||params.getAll("trash").length>1||(params.has("trash")&&!trash)||(trash&&params.get("parent")!==""))throw new MediaHttpError(400,"BUILD_PROJECT_FILE_INVALID");
  return mediaJson(requestId,{ok:true,...await (trash?listOwnedTrashedProjectFolders(scope,params.get("cursor")):listOwnedProjectFolders(scope,params.get("parent")!,params.get("cursor")))});
 }catch(error){return handleMediaError(requestId,error);}
}
export async function POST(req:Request,ctx:Params){
 const requestId=crypto.randomUUID();try{
  if(!enforceSameOriginPost(req))throw new MediaHttpError(403,"BUILD_FORBIDDEN");
  const {buildProjectId}=await ctx.params;const {scope,userId,access}=await requirePrivateMediaProject(req,buildProjectId);
  const budget=await rateLimit(`zoebuild-file-organization:${userId}:${scope.buildProjectId}`,{bucket:"zoebuild-file-organization",limit:300,window:"1 h"}).catch(()=>null);
  if(!budget)throw new MediaHttpError(503,"BUILD_MEDIA_RATE_LIMIT_UNAVAILABLE");if(!budget.ok)throw new MediaHttpError(429,"BUILD_MEDIA_RATE_LIMITED");
  return mediaJson(requestId,{ok:true,...await organizeOwnedProjectFile(scope,await body(req),undefined,req.headers.get("Idempotency-Key")??undefined,access?.supportActor)});
 }catch(error){return handleMediaError(requestId,error);}
}
