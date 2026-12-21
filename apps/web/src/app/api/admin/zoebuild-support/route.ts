import {getCurrentUserAccess} from "@/lib/access/currentUserAccess";
import {prisma} from "@/lib/prisma";
import {appCorsJson,appCorsPreflight,isAppMutationOriginAllowed} from "@/lib/http/appCors";
import {readLimitedHandoffJson} from "@/lib/auth/buildHandoffBody";
import {handoffBuilderOrigin} from "@/lib/auth/buildHandoffProtocol";
import {issueSupportTicket} from "@/lib/auth/buildSupportStore";
import {transferBuilderDraft} from "@/lib/admin/transferBuilderDraft";
import {rateLimit} from "@zoeskoul/platform-server/security/ratelimit";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export const OPTIONS=appCorsPreflight;
export async function POST(req:Request){
  const json=(body:unknown,status=200)=>appCorsJson(req,body,{status});
  if(process.env.ZOEBUILD_ADMIN_SUPPORT_ENABLED!=="1")return json({error:"Admin workspace support is not enabled"},503);
  if(!isAppMutationOriginAllowed(req))return json({error:"Forbidden"},403);
  const access=await getCurrentUserAccess();
  if(!access.authenticated||!access.user||!access.capabilities.isAdmin)return json({error:"Forbidden"},403);
  try{
    const limit=await rateLimit("zoebuild-admin-support:"+access.user.id,{bucket:"zoebuild-admin-support",limit:30,window:"1 h"});
    if(!limit.ok)return json({error:"Too many requests"},429);
    const body=await readLimitedHandoffJson(req,2048);
    if(!body||typeof body.email!=="string"||body.email.trim().length>254)return json({error:"Enter a customer email"},400);
    const target=await prisma.user.findFirst({where:{email:{equals:body.email.trim(),mode:"insensitive"}},select:{id:true,email:true,name:true,roles:true}});
    if(!target||target.id===access.user.id||target.roles.includes("admin"))return json({error:"Customer unavailable"},404);
    if(body.action==="lookup")return json({customer:{id:target.id,email:target.email,name:target.name}});
    if(!["enter","transfer"].includes(String(body.action))||body.targetId!==target.id||typeof body.reason!=="string"||body.reason.trim().length<8||body.reason.length>160||body.confirmed!==true)return json({error:"Confirm the support reason and customer"},400);
    if(body.action==="transfer"){
      if(typeof body.sourceProjectId!=="string"||!await transferBuilderDraft({actorId:access.user.id,targetId:target.id,projectId:body.sourceProjectId.trim(),reason:body.reason}))return json({error:"Only an untouched unpublished ZIP draft owned by you can be copied."},409);
      return json({ok:true});
    }
    const ticket=await issueSupportTicket(access.user.id,target.id,body.reason);
    return json({ticket,action:new URL("/api/auth/support/enter",handoffBuilderOrigin()).toString()});
  }catch{return json({error:"Support request could not be completed"},503);}
}
