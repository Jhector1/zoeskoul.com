import {runWorkflow,WorkflowUnavailable} from "@zoeskoul/ai-client/workflow";
import type {Scope} from "@zoeskoul/ai-client/protocol";
import {mailDesignLimits,parseMailAiRequest} from "@zoeskoul/platform-server/mail/sdk";
import {mailAiGateway,mailAiServicePath,mailApplicationRequestAllowed} from "@zoeskoul/app-config/mail";
import {activeAccountsSessionProof} from "@zoeskoul/platform-server/auth/accountsSessionProof";
import {mailOperationId} from "@zoeskoul/ai-core/generationFundingIdentity";
import {createHash,timingSafeEqual} from "node:crypto";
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
 const directory=process.env.ZOEMAIL_DIRECTORY_ENABLED==="1" ?
   await import("@zoeskoul/platform-server/mail/directory"):null;
 const gateway=directory?await directory.projectPeer("AI",requestedProject):mailAiGateway(process.env,requestedProject);
 if(directory && (!gateway?.route || createHash("sha256").update(req.headers.get("x-zoemail-workspace")??"").digest("hex").slice(0,32)!==gateway.route))throw Error();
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
 if(directory && (await directory.projectPeer("AI",projectId))?.route!==gateway.route)throw Error();
 if(!await verifyAccountsSessionAuthority(userId,identity.authority))throw Error();
 const access=await loadBuildAccessSnapshot(userId);
 if(!resolveBuildAccess(access).canEditWithAi)throw Error();
 const owned=await getBuildProjectCommand({access,buildProjectId:projectId,reader:createPrismaBuildProjectReader(prisma)});
 if(!owned)throw Error();return owned;
 };
 const project=await check();
 const scope:Scope={userId,workspaceId:req.headers.get("x-zoemail-workspace")??"",projectId,mailRequestId:requestId,epoch:session.epoch,expiresAt:session.expiresAt,capability:plan?"email.propose":"email.design"};
 const transport=createRequiredZoeBuildAssistantTransport({transport:createZoeBuildAiJsonTransport(await resolveProjectAssistantTextModel(scope),scope,req.signal),userId,operationId:mailOperationId(userId,projectId,plan===true,requestId),purpose:"edit",beforeReserve:async()=>{await check();}});
 const {identity:_identity,...facts}=input;
 const result=await runWorkflow({scope,signal:req.signal,check:async()=>{await check();}},"mail",
   {input:facts,title:project.title,generate:transport.generateJsonText.bind(transport)});
 if(result.kind!=="done")throw Error();
 const draft=result.value;
 await check();
 return Response.json(draft,{headers:{"Cache-Control":"no-store"}});
 }catch(e){return new Response(null,{status:e instanceof WorkflowUnavailable?503:403});}
}
