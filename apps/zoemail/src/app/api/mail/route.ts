import {readBoundedRequestBody} from "@zoeskoul/platform-server/server/readBoundedRequestBody";
import {MAIL_WORKSPACE_MAX_BYTES} from "@zoeskoul/app-config/mail";
import type {NextRequest} from "next/server";
import {scope,session} from "../../../session";
import {need} from "../../../provider";
import {workspaceCommand,workspaceError} from "../../../workspaceCommand";
export async function POST(req:NextRequest){
  try{
    const identity=await session(req);
    need(req.headers.get("content-type")==="application/json");
    const bytes=await readBoundedRequestBody(req,MAIL_WORKSPACE_MAX_BYTES);
    need(bytes,"TOO_LARGE");
    return await workspaceCommand({tenantId:scope(),identity},JSON.parse(Buffer.from(bytes).toString()));
  }catch(e){return workspaceError(e);}
}
