import "server-only";
import {hasEmptyCommandBody} from "./emptyCommandBody";
import {NextResponse} from "next/server";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {enforceSameOriginPost} from "@zoeskoul/platform-server/http";
import {rateLimit} from "@zoeskoul/platform-server/security/ratelimit";
import {loadCurrentBuildAccessSnapshot} from "./currentBuildAccess";
import {productionHostedSelection,productionHostedRequest,productionHostedScope} from "./hostedProductionPolicy";
import {checkV1Feature} from "../billing/v1FeatureAccess";
import {enqueueHostedPublication} from "./hostedPublicationCommand";
const reply=(body:Record<string,unknown>,status:number)=>NextResponse.json(body,{status,headers:{"Cache-Control":"no-store"}});
export async function handleHostedPublicationCommand(req:Request,projectId:string){
 if(!enforceSameOriginPost(req)) {console.warn("[zoebuild publication admission]",{stage:"same-origin"});return reply({ok:false,code:"BUILD_FORBIDDEN"},403);}
 if(!await hasEmptyCommandBody(req)) {console.warn("[zoebuild publication admission]",{stage:"empty-body"});return reply({ok:false,code:"BUILD_FORBIDDEN"},403);}
 try{
  const access=await loadCurrentBuildAccessSnapshot(req,{requireAuthority:true});
  if(!access.userId)return reply({ok:false,code:"BUILD_AUTH_REQUIRED"},401);
  const owned=await prisma.buildProject.findFirst({where:{id:projectId,stackId:"tanstack-start-v1",status:{not:"archived"},codeProject:{ownerId:access.userId,archivedAt:null}},select:{id:true}});
  if(!owned){console.warn("[zoebuild publication admission]",{stage:"owned-registered-project"});return reply({ok:false,code:"BUILD_FORBIDDEN"},403);}
  if(!productionHostedSelection(projectId,process.env))return reply({ok:false,code:"BUILD_HOSTING_UNAVAILABLE"},503);
  if(!productionHostedScope(projectId,access.userId,process.env)){console.warn("[zoebuild publication admission]",{stage:"hosted-scope"});return reply({ok:false,code:"BUILD_FORBIDDEN"},403);}
  if(!productionHostedRequest(req,projectId,process.env))return reply({ok:false,code:"BUILD_HOSTED_CONTROL_ORIGIN_MISMATCH"},403);
  const denial=await checkV1Feature(access.userId,"publish");if(denial)return reply({ok:false,code:denial.code},denial.status);
  const limited=await rateLimit(`zoebuild-hosted-command:${access.userId}:${projectId}`,{bucket:"zoebuild-hosted-command",limit:12,window:"1 h"});
  if(!limited.ok)return reply({ok:false,code:"BUILD_RATE_LIMITED"},429);
  const command=await enqueueHostedPublication(prisma,{ownerId:access.userId,projectId});
  return reply({ok:true,state:command.status,command,browserAccess:false},command.status==="queued"||command.status==="running"?202:200);
 }catch{return reply({ok:false,code:"BUILD_HOSTED_PUBLICATION_COMMAND_UNAVAILABLE"},503);}
}
