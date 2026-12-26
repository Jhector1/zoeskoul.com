/** Quota-reserved private original upload commands. No R2 credentials leave the server. */
import {hasEmptyCommandBody} from "@/lib/build/emptyCommandBody";
import {enforceSameOriginPost} from "@zoeskoul/platform-server/http";
import {rateLimit} from "@zoeskoul/platform-server/security/ratelimit";
import {handleMediaError,mediaJson,MediaHttpError,readPrivateMediaUpload,requirePrivateMediaProject} from "@/lib/build/privateBuildMediaHttp";
import {createOwnedOriginalMultipartService} from "@/lib/build/zoeOriginalMultipartServer";
import {multipartAdmission} from "@/lib/build/durableOriginalMultipart";
import {multipartOriginalMime,MULTIPART_PART_ENVELOPE} from "@/lib/build/originalMultipartPolicy";
import {readOwnedFileOrganization} from "@/lib/build/projectFileOrganization";
import {organizedProjectAssetMetadata} from "@/lib/build/projectFileInventory";
import {listOwnedOriginalMultipartPending,requestOwnedOriginalMultipartCancellation} from "@/lib/build/prismaOriginalMultipartJournal";

import {acquireZoeGenerationOwnership} from "@zoeskoul/db/zoe-generation-ownership";
import {requestOwnedCompletedOriginalPurge} from "@/lib/build/ownedOriginalPurge";

export const runtime="nodejs";
export const dynamic="force-dynamic";
type Params={params:Promise<{buildProjectId:string}>};
const invalid=()=>new MediaHttpError(400,"BUILD_MEDIA_MULTIPART_INVALID");
const assetPattern=/^asset_[a-f0-9]{32}$/;
// Global per-process admission bound for buffered transport parts, not a file-size allowance.
let activeParts=0;
export async function POST(req:Request,ctx:Params){
 const requestId=crypto.randomUUID();
 try{
  if(!enforceSameOriginPost(req))throw new MediaHttpError(403,"BUILD_FORBIDDEN");
  if(process.env.ZOEBUILD_MULTIPART_CUSTOMER_UPLOAD!=="1")throw new MediaHttpError(503,"BUILD_MEDIA_MULTIPART_NOT_ACTIVATED");
  const {buildProjectId}=await ctx.params;
  const {scope,bound,userId,access}=await requirePrivateMediaProject(req,buildProjectId);
  const query=new URL(req.url).searchParams,action=query.get("action"),assetId=query.get("assetId"),part=query.get("part"),cursor=query.get("cursor");
  if([...query.keys()].some(k=>!["action","assetId","part","cursor"].includes(k))||["action","assetId","part","cursor"].some(k=>query.getAll(k).length>1))throw invalid();
  const service=createOwnedOriginalMultipartService();
  const rate=await rateLimit(`zoebuild-multipart:${userId}`,{bucket:"zoebuild-multipart",limit:180,window:"1 m"}).catch(()=>null);
  if(!rate)throw new MediaHttpError(503,"BUILD_MEDIA_RATE_LIMIT_UNAVAILABLE");
  if(!rate.ok)throw new MediaHttpError(429,"BUILD_MEDIA_RATE_LIMITED");
  if(action==="list"){
   if(assetId!==null||part!==null||!await hasEmptyCommandBody(req)||(cursor!==null&&!assetPattern.test(cursor)))throw invalid();
   return mediaJson(requestId,{ok:true,...await listOwnedOriginalMultipartPending(scope,cursor)});
  }
  if(cursor!==null)throw invalid();
  if(action==="admit"){
   if(assetId!==null||part!==null||req.headers.get("content-type")!=="application/json")throw invalid();
   let input:unknown;try{input=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(await readPrivateMediaUpload(req,8192)));}catch{throw invalid();}
   const admission=multipartAdmission(scope,input);
   if(multipartOriginalMime(admission.name,admission.byteLength)!==admission.mimeType)throw new MediaHttpError(415,"BUILD_MEDIA_MULTIPART_INSPECTOR_REQUIRED");
   return mediaJson(requestId,{ok:true,session:await service.admit(scope,input)},201);
  }
  if(!assetId||!assetPattern.test(assetId))throw invalid();
  if(action==="part"){
   if(!part||!/^([1-9][0-9]{0,3}|10000)$/.test(part)||req.headers.get("content-type")!=="application/octet-stream")throw invalid();
   // Verify ownership and the canonical part plan before reading request bytes.
   const state=await service.status(scope,assetId),number=Number(part);
   if(state.phase!=="uploading"||number>state.partCount||state.partBytes>MULTIPART_PART_ENVELOPE)throw invalid();
   if(activeParts>=4)throw new MediaHttpError(503,"BUILD_MEDIA_MULTIPART_BUSY");
   activeParts++;
   try{
    const bytes=await readPrivateMediaUpload(req,MULTIPART_PART_ENVELOPE);
    const receipt=await service.uploadPart(scope,assetId,number,bytes);
    return mediaJson(requestId,{ok:true,partNumber:receipt!.partNumber,byteLength:receipt!.byteLength});
   }finally{activeParts--;}
  }
  if(action==="purge"){
   if(part!==null||req.headers.get("content-type")!=="application/json")throw invalid();
   let body:unknown;try{body=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(await readPrivateMediaUpload(req,8192)));}catch{throw invalid();}
   if(!body||typeof body!=="object"||Array.isArray(body)||Object.keys(body).join(",")!=="trashedAt"||!("trashedAt" in body)||typeof body.trashedAt!=="string")throw invalid();
   const lock=await acquireZoeGenerationOwnership(scope.buildProjectId);if(!lock)throw new MediaHttpError(409,"BUILD_MEDIA_PURGE_CONFLICT");
   try{await lock.check();return mediaJson(requestId,{ok:true,session:await requestOwnedCompletedOriginalPurge(scope,assetId,body.trashedAt,undefined,access?.supportActor)});}finally{await lock.close();}
  }
  if(part!==null||!await hasEmptyCommandBody(req))throw invalid();
  if(action==="cancel")return mediaJson(requestId,{ok:true,session:await requestOwnedOriginalMultipartCancellation(scope,assetId)});
  const session=action==="start"?await service.start(scope,assetId):action==="finish"?await service.requestCompletion(scope,assetId):action==="status"?await service.status(scope,assetId):null;
  if(!session)throw invalid();
  if(session.phase!=="ready")return mediaJson(requestId,{ok:true,session});
  const asset=await bound.catalog.find(scope,assetId);
  if(!asset||asset.visibility!=="private")throw new MediaHttpError(404,"BUILD_MEDIA_NOT_FOUND");
  const [organization]=await readOwnedFileOrganization(scope,[assetId]);
  if(!organization)throw new MediaHttpError(409,"BUILD_PROJECT_FILE_CONFLICT");
  return mediaJson(requestId,{ok:true,session,asset:organizedProjectAssetMetadata(asset,scope,organization)});
 }catch(error){return handleMediaError(requestId,error);}
}
