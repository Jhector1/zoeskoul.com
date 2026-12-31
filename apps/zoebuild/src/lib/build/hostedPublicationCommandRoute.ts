import "server-only";
import {hasEmptyCommandBody} from "./emptyCommandBody";
import {NextResponse} from "next/server";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {enforceSameOriginPost} from "@zoeskoul/platform-server/http";
import {rateLimit} from "@zoeskoul/platform-server/security/ratelimit";
import {loadCurrentBuildAccessSnapshot} from "./currentBuildAccess";
import {productionHostedSelection,productionHostedRequest,productionHostedScope} from "./hostedProductionPolicy";
import {checkV1Feature} from "../billing/v1FeatureAccess";
import {hosting,remoteHosting} from "@zoeskoul/hosting-client/client";
import {withHostingAdmission} from "../../../../zoehosting/src/authority/admission";
import {enqueueHostedPublication,preparePublication} from "./hostedPublicationCommand";
const reply=(body:Record<string,unknown>,status:number)=>NextResponse.json(body,{status,headers:{"Cache-Control":"no-store"}});
export async function handleHostedPublicationCommand(req:Request,projectId:string){
 if(!enforceSameOriginPost(req)) {console.warn("[zoebuild publication admission]",{stage:"same-origin"});return reply({ok:false,code:"BUILD_FORBIDDEN"},403);}
 if(!await hasEmptyCommandBody(req)) {console.warn("[zoebuild publication admission]",{stage:"empty-body"});return reply({ok:false,code:"BUILD_FORBIDDEN"},403);}
 let stage="session";
 try{
  const access=await loadCurrentBuildAccessSnapshot(req,{requireAuthority:true});
  if(!access.userId)return reply({ok:false,code:"BUILD_AUTH_REQUIRED"},401);
  stage="ownership";
  const owned=await prisma.buildProject.findFirst({where:{id:projectId,stackId:"tanstack-start-v1",status:{not:"archived"},codeProject:{ownerId:access.userId,archivedAt:null}},select:{id:true}});
  if(!owned){console.warn("[zoebuild publication admission]",{stage:"owned-registered-project"});return reply({ok:false,code:"BUILD_FORBIDDEN"},403);}
  if(!productionHostedSelection(projectId,process.env))return reply({ok:false,code:"BUILD_HOSTING_UNAVAILABLE"},503);
  if(!productionHostedScope(projectId,access.userId,process.env)){console.warn("[zoebuild publication admission]",{stage:"hosted-scope"});return reply({ok:false,code:"BUILD_FORBIDDEN"},403);}
  if(!productionHostedRequest(req,projectId,process.env))return reply({ok:false,code:"BUILD_HOSTED_CONTROL_ORIGIN_MISMATCH"},403);
  stage="entitlement";
  const denial=await checkV1Feature(access.userId,"publish");if(denial)return reply({ok:false,code:denial.code},denial.status);
  stage="rate-limit";
  const limited=await rateLimit(`zoebuild-hosted-command:${access.userId}:${projectId}`,{bucket:"zoebuild-hosted-command",limit:12,window:"1 h"});
  if(!limited.ok)return reply({ok:false,code:"BUILD_RATE_LIMITED"},429);
  stage="enqueue";
  if(remoteHosting()){
   const scope={ownerId:access.userId,projectId};
   const sourceVersion=await preparePublication(prisma,scope,access);
   return await hosting(scope,{op:"publish",sourceVersion},req.signal);
  }
  const command=await withHostingAdmission(prisma,"embedded-web",()=>enqueueHostedPublication(prisma,{ownerId:access.userId!,projectId},access));
  return reply({ok:true,state:command.status,command,browserAccess:false},command.status==="queued"||command.status==="running"?202:200);
 }catch(error){
  // Closed codes only. Never disclose source contents, DB errors or credentials.
  const code=error&&typeof error==="object"&&"code" in error?error.code:null;
  const preparationCode=stage==="enqueue"&&["BUILD_PREPARATION_INVALID","BUILD_DEPENDENCY_MANIFEST_UNSUPPORTED","BUILD_DEPENDENCY_LOCK_INVALID"].some(value=>value===code)?String(code):null;
  console.warn("[zoebuild publication admission]",{stage,reason:preparationCode??"unavailable"});
  return preparationCode?reply({ok:false,code:preparationCode},422):reply({ok:false,code:"BUILD_HOSTED_PUBLICATION_COMMAND_UNAVAILABLE"},503);
 }
}
