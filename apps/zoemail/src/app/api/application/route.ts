import {local} from "../../../store";
import {mailApplicationGateway,mailApplicationRequestAllowed,mailStagingFormsEnabled} from "@zoeskoul/app-config/mail";
import { timingSafeEqual } from "node:crypto";
import { readBoundedRequestBody } from "@zoeskoul/platform-server/server/readBoundedRequestBody";
import { submit } from "../../../applications";
import { scope, headers } from "../../../session";
import { need } from "../../../provider";
export async function POST(req: Request) {
  try {
    const gateway=mailApplicationGateway();
    need(gateway && mailApplicationRequestAllowed(req,gateway));
    if(gateway.staging)need(mailStagingFormsEnabled());else local();
    const secret=Buffer.from(gateway.secret),proof=Buffer.from(req.headers.get("x-zoemail-authority")??"");
    need(secret.length===proof.length && timingSafeEqual(secret,proof));
    const tenantId=scope();
    const bytes=await readBoundedRequestBody(req,780000);
    need(bytes);
    const {projectId,owner,input,privateApp}=JSON.parse(Buffer.from(bytes).toString());
    need(typeof projectId==="string" && typeof owner==="string" && input && typeof input==="object" && !Array.isArray(input));
    if(gateway.staging)need(privateApp===false && (input.action==="submit" || input.action==="status"));
    return Response.json(await submit(tenantId,projectId,owner,input,privateApp===true),{headers});
  }catch{return new Response(null,{status:403,headers});}
}
