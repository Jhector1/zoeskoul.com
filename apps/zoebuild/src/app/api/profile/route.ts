import {bodyJsonResponse as json,enforceSameOriginPost} from "@zoeskoul/platform-server/http";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {rateLimit} from "@zoeskoul/platform-server/security/ratelimit";
import {normalizeProfileName,validProfileName,saveSharedProfile} from "@zoeskoul/platform-server/profile/sharedProfile";
import {loadCurrentBuildAccessSnapshot} from "@/lib/build/currentBuildAccess";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export async function PUT(req:Request){
 if(!enforceSameOriginPost(req))return json({code:"FORBIDDEN"},403);
 try{
  const access=await loadCurrentBuildAccessSnapshot(req,{requireAuthority:true});
  if(!access.userId)return json({code:"UNAUTHORIZED"},401);
  const limited=await rateLimit(`profile:${access.userId}`);
  if(!limited.ok)return json({code:"RATE_LIMITED"},429);
  if(!req.headers.get("content-type")?.includes("application/json")||!req.body)return json({code:"INVALID_PROFILE"},400);
  const reader=req.body.getReader();let size=0;const chunks:Uint8Array[]=[];
  try {while(true){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>2048){await reader.cancel();return json({code:"REQUEST_TOO_LARGE"},413);}chunks.push(part.value);}}finally{reader.releaseLock();}
  let input:unknown;try{input=JSON.parse(Buffer.concat(chunks).toString("utf8"));}catch{return json({code:"INVALID_PROFILE"},400);}
  if(!input||typeof input!=="object"||Array.isArray(input)||Object.keys(input).join(",")!=="name"||!("name" in input)||typeof input.name!=="string"||!validProfileName(normalizeProfileName(input.name)))return json({code:"INVALID_PROFILE"},400);
  const user=await saveSharedProfile(prisma,access.userId,{name:input.name});
  return json({user});
 }catch{return json({code:"PROFILE_UNAVAILABLE"},503);}
}
