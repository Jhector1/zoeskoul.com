import {isServiceAuthorized} from "@/lib/auth/buildHandoffProtocol";
import {readLimitedHandoffJson} from "@/lib/auth/buildHandoffBody";
import {exchangeSupportTicket,readSupportSession,revokeSupportSession,extendSupportSession} from "@/lib/auth/buildSupportStore";
export const runtime="nodejs";
export const dynamic="force-dynamic";
const json=(body:unknown,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"no-store"}});
export async function POST(req:Request){
  try{
    if(!isServiceAuthorized(req.headers.get("Authorization")))return json({ok:false},401);
    const body=await readLimitedHandoffJson(req,2048);
    if(!body)return json({ok:false},400);
    if(body.command==="exchange"){const ok=await exchangeSupportTicket(body.ticket,body.sessionHash);return json({ok},ok?200:403);}
    if(body.command==="read"){const session=await readSupportSession(body.sessionHash,body.action);return json({support:session},session?200:401);}
    if(body.command==="extend"){const ok=await extendSupportSession(body.sessionHash);return json({ok},ok?200:403);}
    if(body.command==="revoke"){await revokeSupportSession(body.sessionHash);return json({ok:true});}
    return json({ok:false},400);
  }catch{return json({ok:false},503);}
}
