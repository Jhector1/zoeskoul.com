import {prisma} from "@zoeskoul/platform-server/prisma";
import {rateLimit} from "@zoeskoul/platform-server/security/ratelimit";
import {enforceSameOriginPost} from "@zoeskoul/platform-server/http";
import {loadCurrentBuildAccessSnapshot} from "@/lib/build/currentBuildAccess";
import {resolveZoeBuildOrigins} from "@/lib/appOrigins";
import {readBoundedRequestBody} from "@/lib/commerce/readBoundedRequestBody";
import {generationEmailConsent} from "@/lib/build/zoeGenerationEmailJournal";
import {generationEmailEnabled} from "@/lib/build/zoeGenerationEmailConfig";
import {validGenerationEmailRoot} from "@/lib/build/zoeGenerationEmailPolicy";
export const runtime="nodejs";
export const dynamic="force-dynamic";
const reply=(state:string,status=200)=>Response.json({state},{status,headers:{"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
type Context={params:Promise<{buildProjectId:string}>};
async function handle(req:Request,ctx:Context,subscribe:boolean){
  if(!generationEmailEnabled())return reply("unavailable");
  try{
    if(req.headers.get("sec-fetch-site")!=="same-origin")return reply("unavailable",403);
    if(subscribe&&(req.headers.get("origin")!==new URL(resolveZoeBuildOrigins().zoebuildOrigin).origin||!enforceSameOriginPost(req)||req.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase()!=="application/json"))return reply("unavailable",403);
    const {buildProjectId}=await ctx.params;
    if(!/^[A-Za-z0-9_-]{1,48}$/.test(buildProjectId))return reply("unavailable",400);
    let executionId:unknown;
    if(subscribe){
      const bytes=await readBoundedRequestBody(req,512);if(!bytes)return reply("unavailable",413);
      let v:unknown;try{v=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));}catch{return reply("unavailable",400);}
      if(!v||typeof v!=="object"||Array.isArray(v)||Object.keys(v).sort().join(",")!=="confirmed,executionId"||!("confirmed" in v)||v.confirmed!==true||!("executionId" in v))return reply("unavailable",400);
      executionId=v.executionId;
    }else{
      const q=new URL(req.url).searchParams;if(q.size!==1)return reply("unavailable",400);executionId=q.get("executionId");
    }
    if(!validGenerationEmailRoot(executionId))return reply("unavailable",400);
    const access=await loadCurrentBuildAccessSnapshot(req,{requireAuthority:true});
    if(!access.userId)return reply("unavailable",401);
    if(access.supportActor)return reply("unavailable",403);
    const limited=await rateLimit(`zoebuild-generation-email:${access.userId}:${buildProjectId}`,{bucket:"zoebuild-generation-email",limit:60,window:"1 h"});
    if(!limited.ok)return reply("unavailable",429);
    return reply(await generationEmailConsent(prisma,{projectId:buildProjectId,userId:access.userId,executionId},subscribe));
  }catch{return reply("unavailable",503);}
}
export const GET=(req:Request,ctx:Context)=>handle(req,ctx,false);
export const POST=(req:Request,ctx:Context)=>handle(req,ctx,true);
