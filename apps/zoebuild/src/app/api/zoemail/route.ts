import {draftMail} from "@zoeskoul/ai-core/mail";
import {mailDesignLimits,parseMailAiRequest} from "@zoeskoul/platform-server/mail/sdk";
import {mailAiGateway,mailAiServicePath,mailApplicationRequestAllowed} from "@zoeskoul/app-config/mail";
import {activeAccountsSessionProof} from "@zoeskoul/platform-server/auth/accountsSessionProof";
import {mailOperationId} from "@zoeskoul/ai-core/generationFundingIdentity";
import {timingSafeEqual} from "node:crypto";
import {getBuildProjectCommand,resolveBuildAccess} from "@zoeskoul/build-application";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {verifyAccountsSessionAuthority} from "@zoeskoul/platform-server/auth/accountsSessionAuthority";
import {readBoundedRequestBody} from "@zoeskoul/platform-server/server/readBoundedRequestBody";
import {loadBuildAccessSnapshot} from "@/lib/build/buildAccessSnapshot";
import {createPrismaBuildProjectReader} from "@/lib/build/readBuildProjects";
import {createRequiredZoeBuildAssistantTransport} from "@/lib/build/serverOwnedZoeBuildMetering";
import {createZoeBuildAiJsonTransport} from "@/lib/build/createZoeBuildAiPlanner";
import {resolveProjectAssistantTextModel} from "@/lib/build/v1LocalProjectTextBilling";
export async function POST(req:Request){
 try{
 const production=process.env.NODE_ENV==="production";
 if(!production && process.env.NODE_ENV!=="development")throw Error();
 const requestedProject=req.headers.get("x-zoemail-project")??"";
 const gateway=mailAiGateway(process.env,requestedProject);
 if(!gateway||!mailApplicationRequestAllowed(req,gateway,mailAiServicePath))throw Error();
 const secret=Buffer.from(gateway.secret),proof=Buffer.from(req.headers.get("x-zoemail-ai")??"");
 if(proof.length!==secret.length||!timingSafeEqual(secret,proof))throw Error();
 const bytes=await readBoundedRequestBody(req,mailDesignLimits.wireBytes);if(!bytes)throw Error();
 const input=parseMailAiRequest(JSON.parse(Buffer.from(bytes).toString()));
 const {projectId,identity,requestId,prompt,plan}=input;
 if(production && (requestedProject!==projectId || !gateway.route || (!input.plan && input.media.some(m=>!(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(m.id) &&
   m.url==="https://mail.zoeskoul.com/images/"+gateway.route+"-"+m.id+".png")))))throw Error();
 const session=activeAccountsSessionProof(identity.authority);
 if(!session || (production && !session.browser))throw Error();
 const userId=identity.userId;
 const check=async()=>{
 if(!await verifyAccountsSessionAuthority(userId,identity.authority))throw Error();
 const access=await loadBuildAccessSnapshot(userId);
 if(!resolveBuildAccess(access).canEditWithAi)throw Error();
 const owned=await getBuildProjectCommand({access,buildProjectId:projectId,reader:createPrismaBuildProjectReader(prisma)});
 if(!owned)throw Error();return owned;
 };
 const project=await check();
 const transport=createRequiredZoeBuildAssistantTransport({transport:createZoeBuildAiJsonTransport(await resolveProjectAssistantTextModel(userId),{userId,workspaceId:userId,projectId,mailRequestId:requestId,epoch:session.epoch,expiresAt:session.expiresAt,capability:plan?"email.propose":"email.design"},req.signal),userId,operationId:mailOperationId(userId,projectId,plan===true,requestId),purpose:"edit",beforeReserve:async()=>{await check();}});
 const draft=await draftMail(input,project.title,transport);
 await check();
 return Response.json(draft,{headers:{"Cache-Control":"no-store"}});
 }catch{return new Response(null,{status:403});}
}
