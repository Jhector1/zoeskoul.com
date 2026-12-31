import {prisma} from "@zoeskoul/platform-server/prisma";
import {enforceSameOriginPost} from "@zoeskoul/platform-server/http";
import {loadCurrentBuildAccessSnapshot} from "@/lib/build/currentBuildAccess";
import {reclaimStaleManagedBinaryUploads} from "@/lib/build/managedBinaryReclamation";
import {createZoeBuildNativeReclamationStore} from "@/lib/build/cloudflareR2MediaServer";
export const runtime="nodejs";
export const dynamic="force-dynamic";
const json=(payload:unknown,status=200)=>Response.json(payload,{status,headers:{"Cache-Control":"private, no-store"}});
export async function POST(request:Request){
 if(!enforceSameOriginPost(request))return json({code:"BUILD_FORBIDDEN"},403);
 let access:Awaited<ReturnType<typeof loadCurrentBuildAccessSnapshot>>;
 try{access=await loadCurrentBuildAccessSnapshot(request,{requireAuthority:true});}
 catch{return json({code:"SESSION_AUTHORITY_UNAVAILABLE"},503);}
 if(!access.userId)return json({code:"UNAUTHORIZED"},401);
 try{return json(await reclaimStaleManagedBinaryUploads(prisma,access.userId,createZoeBuildNativeReclamationStore(access.userId)));}
 catch{return json({code:"RESOURCE_RECLAIM_UNAVAILABLE"},503);}
}
