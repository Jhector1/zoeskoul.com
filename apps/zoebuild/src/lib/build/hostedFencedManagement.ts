import "server-only";
import {hasEmptyCommandBody} from "./emptyCommandBody";

import { NextResponse } from "next/server";
import { prisma } from "@zoeskoul/platform-server/prisma";
import { enforceSameOriginPost } from "@zoeskoul/platform-server/http";
import { rateLimit } from "@zoeskoul/platform-server/security/ratelimit";

import { loadCurrentBuildAccessSnapshot } from "./currentBuildAccess";
import { productionHostedSelection, productionHostedRequest, productionHostedScope } from "./hostedProductionPolicy";
import {manage,parseFencedManagement} from "../../../../zoehosting/src/publication/management";
import {hosting,remoteHosting} from "@zoeskoul/hosting-client/client";
import {withHostingAdmission} from "../../../../zoehosting/src/authority/admission";
export {parseFencedManagement};
const fail=(code:string,status:number)=>NextResponse.json({ok:false,code},{status,headers:{"Cache-Control":"no-store"}});
/** Only the canonical production hosting lane is exposed to the browser.
 * Missing hosting readiness is not a missing project or permission to use a local operator path. */
export async function manageHostedPublication(req:Request,ctx:{params:Promise<{buildProjectId:string}>}){
 const {buildProjectId:projectId}=await ctx.params;
 if(req.method!=="GET"&&req.method!=="POST")return fail("BUILD_PUBLISH_INPUT_INVALID",400);
 if(req.method==="POST"&&(!enforceSameOriginPost(req)||!await hasEmptyCommandBody(req)))return fail("BUILD_FORBIDDEN",403);
 try{
  const access=await loadCurrentBuildAccessSnapshot(req,{requireAuthority:true});
  if(!access.userId)return fail("BUILD_AUTH_REQUIRED",401);
  const owned=await prisma.buildProject.findFirst({where:{id:projectId,status:{not:"archived"},stackId:"tanstack-start-v1",codeProject:{ownerId:access.userId,archivedAt:null}},select:{id:true}});
  if(!owned)return fail("BUILD_PROJECT_NOT_FOUND",404);
  const selected=productionHostedSelection(projectId,process.env);
  if(!selected)return fail("BUILD_HOSTING_UNAVAILABLE",503);
  if(!productionHostedScope(projectId,access.userId,process.env))return fail("BUILD_FORBIDDEN",403);
  const production=productionHostedRequest(req,projectId,process.env);
  if(!production)return fail("BUILD_HOSTED_CONTROL_ORIGIN_MISMATCH",403);
  const s={ownerId:access.userId,projectId,publicOrigin:production.publicOrigin,controlOrigin:production.controlOrigin};
  if(req.method==="POST"){
   if(!parseFencedManagement(req.headers))return fail("BUILD_PUBLISH_INPUT_INVALID",400);
  const limited=await rateLimit(`zoebuild-fenced-management:${s.ownerId}:${projectId}`,{bucket:"zoebuild-fenced-management",limit:30,window:"1 h"});if(!limited.ok)return fail("BUILD_RATE_LIMITED",429);
  }
  if(!remoteHosting())return req.method==="GET"?await manage(s,req):await withHostingAdmission(prisma,"embedded-web",()=>manage(s,req));
  const headers=Object.fromEntries(["release-action","release-target","fenced-generation","fenced-operation"]
   .map(key=>"x-zoebuild-"+key).filter(k=>req.headers.has(k)).map(k=>[k,req.headers.get(k)!]));
  return await hosting({ownerId:s.ownerId,projectId},req.method==="GET"?{op:"history"}:{op:"manage",headers},req.signal);
 }catch{return fail("BUILD_FENCED_MANAGEMENT_UNCONFIRMED",503);}
}
