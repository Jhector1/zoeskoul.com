import {NextRequest} from "next/server";
import {MAIL_WORKSPACE_MAX_BYTES} from "@zoeskoul/app-config/mail";
import {resolveZoeBuildOrigins} from "@/lib/appOrigins";
import {SESSION_COOKIE,requestBuilderMailWorkspace} from "@/lib/auth/buildHandoff";
import {supportCookie} from "@/lib/auth/supportSession";
import {readBoundedRequestBody} from "@zoeskoul/platform-server/server/readBoundedRequestBody";
import {workspaceReply,workspaceUnavailable} from "@zoeskoul/platform-server/mail/workspaceTransport";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export async function POST(req:NextRequest){
  try{
    if(req.headers.get("origin")!==resolveZoeBuildOrigins().zoebuildOrigin||req.headers.get("sec-fetch-site")==="cross-site"||req.headers.has("authorization")||req.headers.get("content-type")!=="application/json"||(await supportCookie(req))!==undefined)return workspaceUnavailable(403);
    const bytes=await readBoundedRequestBody(req,MAIL_WORKSPACE_MAX_BYTES);if(!bytes)return workspaceUnavailable();
    const input=JSON.parse(Buffer.from(bytes).toString());
    if(!input||typeof input!=="object"||Array.isArray(input)||typeof input.projectId!=="string"||! /^[A-Za-z0-9_-]{1,128}$/.test(input.projectId)||["userId","identity","tenantId","sessionHash","owner","authority"].some(k=>Object.hasOwn(input,k)))return workspaceUnavailable(403);
    const result=requestBuilderMailWorkspace(req.cookies.get(SESSION_COOKIE)?.value,input.projectId,input);
    return result?workspaceReply(await result):workspaceUnavailable(401);
  }catch{return workspaceUnavailable();}
}
