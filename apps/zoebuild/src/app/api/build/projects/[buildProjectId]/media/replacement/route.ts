/** Owner-scoped durable image replacement. Browser submits IDs only. */
import {ZOEBUILD_TIMING} from "@zoeskoul/build-executor-contracts";
import {createZoeBuildRequestBudget,ZoeBuildRequestBudgetError} from "@/lib/build/zoebuildRequestBudget";
import {enforceSameOriginPost} from "@zoeskoul/platform-server/http";
import {rateLimit} from "@zoeskoul/platform-server/security/ratelimit";
import {handleMediaError,mediaJson,MediaHttpError,readPrivateMediaUpload,requirePrivateMediaProject,requirePrivateMediaReadBudget} from "@/lib/build/privateBuildMediaHttp";
import {admitOwnedImageReplacement,listOwnedImageReplacementCandidates,listOwnedImageReplacementStatuses,readOwnedImageReplacementStatus} from "@/lib/build/managedImageReplacementJournal";
import {IMAGE_REPLACEMENT_ASSET,isReplacementOperationId,parseImageReplacementCommand} from "@/lib/build/managedImageReplacementCommand";
import {ManagedBinaryRevisionError} from "@/lib/build/managedBinaryRevision";
export const runtime="nodejs";
export const dynamic="force-dynamic";
type Params={params:Promise<{buildProjectId:string}>};
const bad=()=>new MediaHttpError(400,"MANAGED_REPLACEMENT_PROMOTION_INVALID");
function respondError(id:string,error:unknown){
 if(error instanceof ManagedBinaryRevisionError)return mediaJson(id,{ok:false,code:error.code},409);
 return handleMediaError(id,error);
}
export async function GET(req:Request,ctx:Params){
 const requestId=crypto.randomUUID();
 const budget=createZoeBuildRequestBudget(req.signal,ZOEBUILD_TIMING.replacementRead.serverRequestMs);
 let stage="authorize";
 try{
  const {buildProjectId}=await budget.wait(()=>ctx.params);
  const {scope,userId}=await budget.wait(()=>requirePrivateMediaProject(req,buildProjectId));
  stage="rate-limit";
  await budget.wait(()=>requirePrivateMediaReadBudget(userId,scope.buildProjectId));
  stage="read";
  const query=new URL(req.url).searchParams;
  if([...query.keys()].some(k=>!["sourceAssetId","nodeId","baseVersion","cursor","operationId"].includes(k)||query.getAll(k).length!==1))throw bad();
  const operationId=query.get("operationId"),asset=query.get("sourceAssetId"),node=query.get("nodeId"),base=query.get("baseVersion"),cursor=query.get("cursor");
  if(operationId!==null){if(!isReplacementOperationId(operationId)||query.size!==1)throw bad();const operation=await budget.wait(()=>readOwnedImageReplacementStatus(scope,operationId));if(!operation)throw new MediaHttpError(404,"BUILD_MEDIA_NOT_FOUND");return mediaJson(requestId,{ok:true,operation});}
  if(!query.size)return mediaJson(requestId,{ok:true,operations:await budget.wait(()=>listOwnedImageReplacementStatuses(scope))});
  if(process.env.ZOEBUILD_MANAGED_REPLACEMENT!=="1")throw new MediaHttpError(503,"MANAGED_REPLACEMENT_NOT_ACTIVATED");
  if((asset===null)===(node===null)||(cursor!==null&&!IMAGE_REPLACEMENT_ASSET.test(cursor))||(base!==null&&(!/^[1-9][0-9]{0,9}$/.test(base)||Number(base)>=2147483647)))throw bad();
  if(asset!==null){if(!IMAGE_REPLACEMENT_ASSET.test(asset))throw bad();return mediaJson(requestId,{ok:true,...await budget.wait(()=>listOwnedImageReplacementCandidates(scope,{sourceAssetId:asset,...(base!==null?{baseVersion:Number(base)}:{})},cursor))});}
  if(node===null||!node||node.length>128||/[\x00-\x1f]/.test(node)||base===null)throw bad();
  return mediaJson(requestId,{ok:true,...await budget.wait(()=>listOwnedImageReplacementCandidates(scope,{nodeId:node,baseVersion:Number(base)},cursor))});
 }catch(error){
  if(error instanceof ZoeBuildRequestBudgetError||budget.signal.aborted){
   const status=error instanceof ZoeBuildRequestBudgetError?error.status:budget.failure().status;
   console.warn("[ZOE-REPLACEMENT-READ-FAILURE]",{requestId,stage,status});
   return mediaJson(requestId,{ok:false,code:status===408?"BUILD_MEDIA_READ_CANCELLED":"BUILD_MEDIA_READ_DEADLINE"},status);
  }
  return respondError(requestId,error);
 }
}
export async function POST(req:Request,ctx:Params){
 const requestId=crypto.randomUUID();
 try{
  if(!enforceSameOriginPost(req))throw new MediaHttpError(403,"BUILD_FORBIDDEN");
  // Temporary release gate until live Runner/DB acceptance. Not a plan cap.
  if(process.env.ZOEBUILD_MANAGED_REPLACEMENT!=="1")throw new MediaHttpError(503,"MANAGED_REPLACEMENT_NOT_ACTIVATED");
  const {buildProjectId}=await ctx.params;
  const {scope,userId,access}=await requirePrivateMediaProject(req,buildProjectId);
  const rate=await rateLimit(`zoebuild-image-replacement:${userId}`,{bucket:"zoebuild-image-replacement",limit:30,window:"1 m"}).catch(()=>null);
  if(!rate)throw new MediaHttpError(503,"BUILD_MEDIA_RATE_LIMIT_UNAVAILABLE");
  if(!rate.ok)throw new MediaHttpError(429,"BUILD_MEDIA_RATE_LIMITED");
  if(req.headers.get("content-type")!=="application/json")throw bad();
  let raw:unknown;try{raw=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(await readPrivateMediaUpload(req,4096)));}catch{throw bad();}
  const command=parseImageReplacementCommand(raw);if(!command)throw bad();
  return mediaJson(requestId,{ok:true,operation:await admitOwnedImageReplacement(scope,command,access?.supportActor)},202);
 }catch(error){return respondError(requestId,error);}
}
