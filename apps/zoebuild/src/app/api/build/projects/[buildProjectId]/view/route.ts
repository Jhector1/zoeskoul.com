import {enforceSameOriginPost} from "@zoeskoul/platform-server/http";
import {rateLimit} from "@zoeskoul/platform-server/security/ratelimit";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {loadCurrentBuildAccessSnapshot} from "@/lib/build/currentBuildAccess";
import {recordOwnedProjectView} from "@/lib/build/recordProjectView";
export const runtime="nodejs";
export async function POST(req:Request,ctx:{params:Promise<{buildProjectId:string}>}){
 const empty=(status:number)=>new Response(null,{status,headers:{"Cache-Control":"no-store"}});
 if(!enforceSameOriginPost(req))return empty(403);
 try{
  const access=await loadCurrentBuildAccessSnapshot(req,{requireAuthority:true});if(!access.userId)return empty(401);
  const {buildProjectId}=await ctx.params;if(!/^[A-Za-z0-9_-]{4,128}$/.test(buildProjectId))return empty(400);
  const limit=await rateLimit(`zoebuild-project-view:${access.userId}`,{bucket:"zoebuild-project-view",limit:120,window:"1 h"});if(!limit.ok)return empty(429);
  await recordOwnedProjectView(prisma,access.userId,buildProjectId);return empty(204);
 }catch{return empty(503);}
}
