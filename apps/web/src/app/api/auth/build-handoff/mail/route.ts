import {mailWorkspaceGateway,mailWorkspaceOwnerGateway,mailWorkspaceServicePath,MAIL_WORKSPACE_MAX_BYTES} from "@zoeskoul/app-config/mail";
import {isServiceAuthorized,isSha256,sha256} from "@/lib/auth/buildHandoffProtocol";
import {prisma} from "@/lib/prisma";
import {builderLogoutAuthority} from "@/lib/auth/buildHandoffStore";
import {verifyAccountsSessionAuthority} from "@zoeskoul/platform-server/auth/accountsSessionAuthority";
import {readBoundedRequestBody} from "@zoeskoul/platform-server/server/readBoundedRequestBody";
import {workspaceReply,workspaceUnavailable} from "@zoeskoul/platform-server/mail/workspaceTransport";
import {assertAccountsStagingDatabase} from "@zoeskoul/platform-server/auth/accountsStagingDatabase";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export async function POST(req:Request){
  try{
    if(!isServiceAuthorized(req.headers.get("authorization"))||req.headers.has("cookie")||req.headers.has("origin")||req.headers.get("content-type")!=="application/json")return workspaceUnavailable(403);
    const bytes=await readBoundedRequestBody(req,MAIL_WORKSPACE_MAX_BYTES+2048);if(!bytes)return workspaceUnavailable();
    const data=JSON.parse(Buffer.from(bytes).toString());
    if(!data||Object.keys(data).sort().join(",")!=="input,projectId,sessionHash"||!isSha256(data.sessionHash)||typeof data.projectId!=="string"||! /^[A-Za-z0-9_-]{1,128}$/.test(data.projectId)||!data.input||typeof data.input!=="object"||Array.isArray(data.input)||data.input.projectId!==data.projectId)return workspaceUnavailable(403);
    if(process.env.ZOEMAIL_DIRECTORY_ENABLED==="1"){
      const {forwardWorkspace,directoryEnabled}=await import("@zoeskoul/platform-server/mail/directory");
      if(!directoryEnabled())return workspaceUnavailable();
      const authority=await builderLogoutAuthority(data.sessionHash);
      if(!authority?.proof||!await verifyAccountsSessionAuthority(authority.userId,authority.proof))return workspaceUnavailable(401);
      return forwardWorkspace({userId:authority.userId,authority:authority.proof},data.projectId,data.input);
    }
    let gateway=mailWorkspaceGateway(process.env,data.projectId);
    const ownerRouting=process.env.NODE_ENV==="production" && process.env.ZOEMAIL_PRODUCTION_ENABLED==="1" && process.env.ZOEMAIL_WORKSPACE_OWNER_ROUTING_ENABLED==="1";
    if(!gateway && !ownerRouting)return workspaceUnavailable();
    if(gateway?.staging)await assertAccountsStagingDatabase();
    const authority=await builderLogoutAuthority(data.sessionHash);
    if(!authority?.proof||!await verifyAccountsSessionAuthority(authority.userId,authority.proof))return workspaceUnavailable(401);
    if(!gateway){
      // Only the verified Accounts identity selects its canonical personal peer.
      // Never route an archived, foreign or missing project. Tenant authorization
      // and explicit enrollment remain mandatory even after this read succeeds.
      if(!/^[A-Za-z0-9_-]{1,123}$/.test(authority.userId))return workspaceUnavailable(403);
      const route=sha256("mail-"+authority.userId).slice(0,32);
      gateway=mailWorkspaceOwnerGateway(process.env,data.projectId,route);
      if(!gateway)return workspaceUnavailable();
      const owned=await prisma.buildProject.findFirst({where:{id:data.projectId,status:{not:"archived"},
        codeProject:{ownerId:authority.userId,archivedAt:null}},select:{id:true}});
      if(!owned)return workspaceUnavailable(403);
    }
    const result=await fetch(gateway.origin+mailWorkspaceServicePath,{method:"POST",headers:{"Content-Type":"application/json","x-zoemail-workspace":gateway.secret},body:JSON.stringify({identity:{userId:authority.userId,authority:authority.proof},projectId:data.projectId,input:data.input}),cache:"no-store",redirect:"error",signal:AbortSignal.timeout(120000)});
    return workspaceReply(result);
  }catch{return workspaceUnavailable();}
}
