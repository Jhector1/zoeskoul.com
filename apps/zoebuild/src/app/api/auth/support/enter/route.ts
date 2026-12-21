import {NextResponse,type NextRequest} from "next/server";
import {getProductionAppOrigin,getLocalAppOrigin} from "@zoeskoul/app-config";
import {isOpaque,randomOpaque,sha256,websiteSupportPost,requireHandoffOrigins} from "@/lib/auth/buildHandoff";
import {SUPPORT_COOKIE} from "@/lib/auth/supportPolicy";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export async function POST(req:NextRequest){
  const adminOrigin=process.env.NODE_ENV==="development"?getLocalAppOrigin("admin"):getProductionAppOrigin("admin");
  if(req.headers.get("origin")!==adminOrigin)return new Response("Forbidden",{status:403});
  try{
    if(Number(req.headers.get("content-length")??0)>512)return new Response("Invalid request",{status:413});
    if(req.headers.get("content-type")?.split(";")[0]!=="application/x-www-form-urlencoded"||!req.body)return new Response("Invalid request",{status:400});
    const reader=req.body.getReader(),chunks:Buffer[]=[];let size=0;
    try{while(true){const item=await reader.read();if(item.done)break;size+=item.value.byteLength;if(size>512){await reader.cancel();return new Response("Invalid request",{status:413});}chunks.push(Buffer.from(item.value));}}
    finally{reader.releaseLock();}
    const raw=Buffer.concat(chunks).toString("utf8");
    const ticket=new URLSearchParams(raw).get("ticket");
    if(!isOpaque(ticket))return new Response("Invalid support ticket",{status:400});
    const {zoebuildOrigin}=requireHandoffOrigins();
    const prior=req.cookies.get(SUPPORT_COOKIE)?.value;
    if(isOpaque(prior)&&!(await websiteSupportPost({command:"revoke",sessionHash:sha256(prior)})).ok)return new Response("Previous support session could not be revoked",{status:503});
    const token=randomOpaque();
    const exchanged=await websiteSupportPost({command:"exchange",ticket,sessionHash:sha256(token)});
    if(!exchanged.ok)return new Response("Support ticket unavailable or expired",{status:exchanged.status===403?403:503});
    const response=NextResponse.redirect(new URL("/en/projects",zoebuildOrigin),303);
    // Session cookie is retained until explicit exit even after server expiry;
    // never silently fall back to the operator's previous account.
    response.cookies.set(SUPPORT_COOKIE,token,{httpOnly:true,secure:true,sameSite:"lax",path:"/"});
    response.headers.set("Cache-Control","no-store");response.headers.set("Referrer-Policy","no-referrer");
    return response;
  }catch{return new Response("Support entry unavailable",{status:503});}
}
