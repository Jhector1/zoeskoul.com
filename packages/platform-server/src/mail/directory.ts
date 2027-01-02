import "server-only";
import {createHmac} from "node:crypto";
import {accountsProductionMailEnabled} from "@zoeskoul/app-config/accounts";
import {mailWorkspaceServicePath} from "@zoeskoul/app-config/mail";
import {prisma} from "../prisma";
import {workspaceReply,workspaceUnavailable} from "./workspaceTransport";
import type {Principal} from "../access/business";
import {browserActive} from "../auth/browserAuthority";

type Channel="WORKSPACE"|"AI"|"GATEWAY";
type Env=Readonly<Record<string,string|undefined>>;
export function directoryEnabled(env:Env=process.env) {
  return accountsProductionMailEnabled(env) && env.ZOEMAIL_DIRECTORY_ENABLED==="1" &&
    !env.ZOEMAIL_RUNTIME_LOGIN && !env.ZOEMAIL_BUSINESS && env.ZOEMAIL_RETENTION_ONLY!=="1";
}
// Only private services hold a channel key. Runtimes receive one derived secret.
export function directoryPeer(channel:Channel,route:string,env:Env=process.env){
  const key=env["ZOEMAIL_DIRECTORY_"+channel+"_KEY"];
  if(!directoryEnabled(env)||!key||!/^[0-9a-f]{64}$/.test(key)||!/^[a-f0-9]{32}$/.test(route)||
     env["ZOEMAIL_"+(channel==="GATEWAY"?"FORMS":channel)+"_ENABLED"]!=="1"||
     [env.AUTH_SECRET,env.NEXTAUTH_SECRET,env.ZOESKOUL_BUILD_HANDOFF_SECRET,env.ZOEMAIL_UNSUBSCRIBE_SECRET,
      env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET,env.ZOEBUILD_FLY_RECEIVER_AUTHORITY_SECRET].includes(key)||
     ["WORKSPACE","GATEWAY","AI"].some(c=>c!==channel && env["ZOEMAIL_DIRECTORY_"+c+"_KEY"]===key))
    throw Error("MAIL_SERVICE_UNAVAILABLE");
  const secret=createHmac("sha256",Buffer.from(key,"hex")).update("mail:v2:"+channel+":"+route).digest("hex");
  return {route,secret,staging:false,origin:channel==="AI"?"http://zoebuild:3004":"http://zoemail-"+route+":3006"};
}
export async function projectPeer(channel:"AI"|"GATEWAY",project:string){
  if(!directoryEnabled() || !/^[A-Za-z0-9_-]{1,128}$/.test(project))return null;
  const [row]=await prisma.$queryRaw<{route:string|null}[]>`SELECT public.mail_project_route(${project}) AS route`;
  return row?.route?directoryPeer(channel,row.route):null;
}
export async function forwardWorkspace(identity:Principal,project:string|null,input:Record<string,unknown>,selected:string|null=null){
  try{
    if(!directoryEnabled() || !identity.authority.browser || !await browserActive(identity.userId,identity.authority))
      return workspaceUnavailable(401);
    const [row]=await prisma.$queryRaw<{status:string;route:string|null}[]>
      `SELECT * FROM public.mail_request_workspace(${identity.userId},${identity.authority.epoch}::uuid,${project}::text,${selected}::text)`;
    if(row?.status==="MAIL_DENIED")return workspaceUnavailable(403);
    if(row && ["MAIL_PROVISIONING","MAIL_SETUP_FAILED","MAIL_SUBSCRIPTION_REQUIRED"].includes(row.status))
      return Response.json({error:row.status},{status:row.status==="MAIL_PROVISIONING"?425:row.status==="MAIL_SUBSCRIPTION_REQUIRED"?402:503,
        headers:{"Cache-Control":"private, no-store","Retry-After":"15"}});
    if(row?.status!=="ready" || !row.route)throw Error();
    const gateway=directoryPeer("WORKSPACE",row.route);
    return workspaceReply(await fetch(gateway.origin+mailWorkspaceServicePath,{
      method:"POST",redirect:"error",cache:"no-store",signal:AbortSignal.timeout(120000),
      headers:{"Content-Type":"application/json","x-zoemail-workspace":gateway.secret},
      body:JSON.stringify({identity:{userId:identity.userId,authority:identity.authority},projectId:project,input})
    }));
  }catch{
    return Response.json({error:"MAIL_SERVICE_UNAVAILABLE"},{status:503,headers:{"Cache-Control":"private, no-store"}});
  }
}
