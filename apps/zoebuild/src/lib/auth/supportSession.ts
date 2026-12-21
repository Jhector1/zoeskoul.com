import "server-only";
import {cookies,headers} from "next/headers";
import {NextRequest} from "next/server";
import {isAppSessionResponse,type AppSessionResponse} from "@zoeskoul/api-contracts";
import {isOpaque,sha256,websiteSupportPost} from "./buildHandoff";
import {SUPPORT_COOKIE,SUPPORT_PATH_HEADER,SUPPORT_METHOD_HEADER,supportRouteAllowed} from "./supportPolicy";
export type SupportSession={session:Extract<AppSessionResponse,{authenticated:true}>;actorId:string;targetId:string;reason:string;expiresAt:string;sessionHash:string};
export async function supportCookie(req?:Request):Promise<string|undefined>{
  return req?new NextRequest("https://zoebuild.invalid/",{headers:{cookie:req.headers.get("cookie")??""}}).cookies.get(SUPPORT_COOKIE)?.value:(await cookies()).get(SUPPORT_COOKIE)?.value;
}
export async function readSupportContext(req?:Request):Promise<SupportSession|null>{
  const token=await supportCookie(req);
  if(!isOpaque(token))return null;
  const requestHeaders=req?.headers??await headers();
  const path=requestHeaders.get(SUPPORT_PATH_HEADER),method=requestHeaders.get(SUPPORT_METHOD_HEADER);
  if(!path||!method||!supportRouteAllowed(method,path))return null;
  const sessionHash=sha256(token);
  const response=await websiteSupportPost({command:"read",sessionHash,action:method+" "+path});
  if(response.status===401)return null;
  if(!response.ok)throw Error("SUPPORT_AUTHORITY_UNAVAILABLE");
  const raw=(await response.json()).support;
  if(!raw||!isAppSessionResponse(raw.session)||!raw.session.authenticated||typeof raw.actorId!=="string"||typeof raw.targetId!=="string"||raw.targetId!==raw.session.user.id||raw.actorId===raw.targetId||typeof raw.reason!=="string"||typeof raw.expiresAt!=="string"||!(Date.parse(raw.expiresAt)>Date.now()))return null;
  return {...raw,sessionHash} as SupportSession;
}
