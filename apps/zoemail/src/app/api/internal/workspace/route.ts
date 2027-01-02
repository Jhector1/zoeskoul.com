import {timingSafeEqual} from "node:crypto";
import {mailApplicationRequestAllowed,mailWorkspaceGateway,mailWorkspaceServicePath,MAIL_WORKSPACE_MAX_BYTES} from "@zoeskoul/app-config/mail";
import {readBoundedRequestBody} from "@zoeskoul/platform-server/server/readBoundedRequestBody";
import {activeAccountsSessionProof} from "@zoeskoul/platform-server/auth/accountsSessionProof";
import {scope,verify,headers} from "../../../../session";
import {workspaceCommand,workspaceError} from "../../../../workspaceCommand";
import {need} from "../../../../provider";
export async function POST(req:Request){
  try{
    const gateway=mailWorkspaceGateway();
    if(!gateway || !mailApplicationRequestAllowed(req,gateway,mailWorkspaceServicePath))return new Response(null,{status:403,headers});
    const secret=Buffer.from(gateway.secret),given=Buffer.from(req.headers.get("x-zoemail-workspace")??"");
    if(secret.length!==given.length || !timingSafeEqual(secret,given))return new Response(null,{status:403,headers});
    const bytes=await readBoundedRequestBody(req,MAIL_WORKSPACE_MAX_BYTES+2048);
    need(bytes,"TOO_LARGE");
    const envelope=JSON.parse(Buffer.from(bytes).toString());
    need(envelope && Object.keys(envelope).sort().join(",")==="identity,input,projectId");
    const {identity,projectId,input}=envelope;
    need((projectId===null && process.env.ZOEMAIL_DIRECTORY_PEER==="1" && gateway.route) ||
      (typeof projectId==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(projectId)));
    const proof=activeAccountsSessionProof(identity?.authority);
    need(proof?.browser && typeof identity.userId==="string" && await verify(identity.userId,proof),"MAIL_SESSION_EXPIRED");
    return await workspaceCommand({tenantId:scope(),identity:{userId:identity.userId,authority:proof}},input,projectId??undefined);
  }catch(e){return workspaceError(e);}
}
