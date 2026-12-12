import {NextResponse} from "next/server";
import {enforceSameOriginPost,exceedsContentLength} from "@zoeskoul/platform-server/http";
import {rateLimit} from "@zoeskoul/platform-server/security/ratelimit";
import {readBuilderCapabilityRevision,resolveBuilderCapability} from "@zoeskoul/platform-server/billing/platformCapabilityPolicy";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {loadCurrentBuildAccessSnapshot} from "@/lib/build/currentBuildAccess";
import {executeV1FreeChat,freeChatOperationKey} from "@/lib/billing/v1FreeChat";
export const runtime="nodejs";
export const dynamic="force-dynamic";
const json=(value:unknown,status=200)=>NextResponse.json(value,{status,headers:{"Cache-Control":"private, no-store"}});
export async function POST(request:Request){
 if(!enforceSameOriginPost(request))return json({code:"FREE_CHAT_FORBIDDEN"},403);
 let access:Awaited<ReturnType<typeof loadCurrentBuildAccessSnapshot>>;
 try{access=await loadCurrentBuildAccessSnapshot(request,{requireAuthority:true});}catch{return json({code:"SESSION_AUTHORITY_UNAVAILABLE"},503);}
 if(!access.userId)return json({code:"AUTH_REQUIRED"},401);
 if(access.entitlements.length!==0)return json({code:"FREE_CHAT_NOT_ELIGIBLE"},403);
 if(exceedsContentLength(request,8192))return json({code:"FREE_CHAT_INPUT_INVALID"},413);
 let prompt:string,operationId:string;
 try{const raw=await request.text();if(Buffer.byteLength(raw,"utf8")>8192)throw Error();const body=JSON.parse(raw);if(!body||typeof body!=="object"||Array.isArray(body)||Object.keys(body).length!==2||typeof body.prompt!=="string"||typeof body.operationId!=="string"||!body.prompt.trim()||Buffer.byteLength(body.prompt.trim(),"utf8")>6000)throw Error();prompt=body.prompt;operationId=body.operationId;freeChatOperationKey(access.userId,operationId);}catch{return json({code:"FREE_CHAT_INPUT_INVALID"},400);}
 const limit=await rateLimit(`zoebuild-free-chat:${access.userId}`,{bucket:"zoebuild-free-chat",limit:20,window:"1 h"}).catch(()=>null);
 if(!limit)return json({code:"FREE_CHAT_RATE_LIMIT_UNAVAILABLE"},503);
 if(!limit.ok)return json({code:"FREE_CHAT_RATE_LIMITED"},429);
 try{
  const {configuration}=await readBuilderCapabilityRevision(prisma);
  if(!resolveBuilderCapability({configuration,plan:"free",feature:"chat",eligible:true,operationReady:true}))return json({code:"BUILDER_V1_FEATURE_NOT_INCLUDED"},403);
  return json(await executeV1FreeChat({client:prisma,userId:access.userId,operationId,prompt}));}
 catch(error){const code=error instanceof Error&&"code" in error?error.code:null;if(code==="INSUFFICIENT_CREDITS")return json({code:"FREE_CHAT_CREDITS_EXHAUSTED"},402);return json({code:"FREE_CHAT_UNAVAILABLE_REVIEW_BEFORE_RETRY"},503);}
}
