import {readBoundedRequestBody} from "@zoeskoul/platform-server/server/readBoundedRequestBody";
import {MAIL_WORKSPACE_MAX_BYTES} from "@zoeskoul/app-config/mail";
import type {NextRequest} from "next/server";
import {authorizeWorkspace,headers,scope,session} from "../../../session";
import {need} from "../../../provider";
import {workspaceCommand,workspaceError} from "../../../workspaceCommand";
export async function POST(req:NextRequest){
  try{
    const identity=await session(req);
    try {
      await authorizeWorkspace(identity.userId,identity.authority);
    } catch(error) {
      if(error instanceof Error && (error.message==="MAIL_DENIED" || error.message==="MAIL_POLICY_UNAVAILABLE"))
        return Response.json({error:"MAIL_WORKSPACE_REQUIRED"},{status:403,headers});
      throw error;
    }
    need(req.headers.get("content-type")==="application/json");
    const bytes=await readBoundedRequestBody(req,MAIL_WORKSPACE_MAX_BYTES);
    need(bytes,"TOO_LARGE");
    return await workspaceCommand({tenantId:scope(),identity},JSON.parse(Buffer.from(bytes).toString()));
  }catch(e){return workspaceError(e);}
}
