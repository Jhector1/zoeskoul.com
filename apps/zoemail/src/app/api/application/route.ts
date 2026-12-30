import {registeredSite} from "../../../runtimePolicy";
import {local} from "../../../store";
import {mailProductionFormsEnabled,mailApplicationGateway,mailApplicationRequestAllowed,mailStagingFormsEnabled} from "@zoeskoul/app-config/mail";
import { timingSafeEqual } from "node:crypto";
import { readBoundedRequestBody } from "@zoeskoul/platform-server/server/readBoundedRequestBody";
import { submit } from "../../../applications";
import { scope, headers } from "../../../session";
import { need } from "../../../provider";
export async function POST(req: Request) {
  try {
    const site=registeredSite(req);
    if(site){
      const bytes=await readBoundedRequestBody(req,760000);
      need(bytes);
      const input=JSON.parse(Buffer.from(bytes).toString());
      need(input && (input.action==="submit" || input.action==="status"));
      return Response.json(await submit(scope(),site.projectId,site.owner,input,false),{headers});
    }
    const gateway=mailApplicationGateway();
    need(gateway && mailApplicationRequestAllowed(req,gateway));
    if(gateway.route)need(mailProductionFormsEnabled());else if(gateway.staging)need(mailStagingFormsEnabled());else local();
    const secret=Buffer.from(gateway.secret),proof=Buffer.from(req.headers.get("x-zoemail-authority")??"");
    need(secret.length===proof.length && timingSafeEqual(secret,proof));
    const tenantId=scope();
    const bytes=await readBoundedRequestBody(req,780000);
    need(bytes);
    const {projectId,owner,input,privateApp}=JSON.parse(Buffer.from(bytes).toString());
    need(typeof projectId==="string" && typeof owner==="string" && input && typeof input==="object" && !Array.isArray(input));
    if(gateway.staging || gateway.route)need(privateApp===false && (input.action==="submit" || input.action==="status"));
    return Response.json(await submit(tenantId,projectId,owner,input,privateApp===true),{headers});
  }catch{return new Response(null,{status:403,headers});}
}
