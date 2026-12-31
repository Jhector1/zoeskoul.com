import "server-only";
import {generationImageReference} from "./generationImageReference";
import type {Grant} from "@zoeskoul/storage-client/protocol";
import {enforceSameOriginPost} from "@zoeskoul/platform-server/http";
import {createZoeBuildPrivateR2ObjectStore} from "@/lib/build/cloudflareR2MediaServer";
import {MediaGenerationError} from "@/lib/build/zoeMediaGeneration";
import {parseVideoGenerationInput} from "@/lib/build/zoeVideoGenerationInput";
import {createZoeGeminiVideoProvider,ZOE_GEMINI_VIDEO_MODEL} from "@/lib/build/zoeGeminiVideoGeneration";
import {createCreditMeteredVideoJobPort} from "@/lib/build/zoeMediaJobStore";
import {startDurableVideoJob} from "@/lib/build/zoeVideoJobLifecycle";
import type {ZoeMediaReference} from "@/lib/build/zoeMediaGenerationProvider";
import {requirePrivateMediaReadBudget} from "@/lib/build/privateBuildMediaHttp";
import {authorizeLocalCreditMedia,authorizeLocalCreditMediaStart} from "@/lib/build/v1LocalCreditMediaAdmission";

/** The same authenticated, metered start serves the HTTP adapter and the
 * durable worker. Provider dispatch never precedes the exclusive job claim.
 * An already funded video continues settlement through the existing poller. */
export async function generateZoeProjectVideo(req:Request,projectId:string,body:unknown,agent?:Readonly<{userId:string;checkExecution:()=>Promise<void>}>){
    if(!enforceSameOriginPost(req))throw new MediaGenerationError("BUILD_FORBIDDEN",403);
    await agent?.checkExecution();
    const authorized=await authorizeLocalCreditMedia(req,projectId,"video");
    const {scope,bound,userId}=authorized;
    if(agent&&agent.userId!==userId)throw new MediaGenerationError("BUILD_FORBIDDEN",403);
    await requirePrivateMediaReadBudget(userId,scope.buildProjectId);
    const binding={...scope,providerId:"gemini",modelId:ZOE_GEMINI_VIDEO_MODEL};
    const store=createZoeBuildPrivateR2ObjectStore();
    const storage={actorUserId:userId,buildProjectId:scope.buildProjectId,ownership:bound.ownership,catalog:bound.catalog,store};
    const input=parseVideoGenerationInput(body);

    const {fundingScope,adminSupportByUserId,customerSupportActor}=await authorizeLocalCreditMediaStart(authorized,"video");
    let reference:ZoeMediaReference|undefined,grant:Grant|undefined;
    if(input.referenceAssetId){
      const access={...storage,assetId:input.referenceAssetId};
      ({reference,grant}=await generationImageReference(access,input.requestId,"video"));
    }
    const provider=createZoeGeminiVideoProvider({...scope,jobId:input.requestId,referenceAssetId:input.referenceAssetId,...(grant?{grant}:{})});
    const port=createCreditMeteredVideoJobPort({...scope,modelId:binding.modelId,request:input,fundingScope,...(adminSupportByUserId?{adminSupportByUserId}:{}),...(customerSupportActor?{customerSupportActor}:{})});
    return startDurableVideoJob({...port,claim:async()=>{await agent?.checkExecution();return port.claim();}},async()=>{
      await agent?.checkExecution();
      return provider.start({kind:"video",prompt:input.prompt,aspectRatio:input.aspectRatio,durationSeconds:input.durationSeconds,resolution:input.resolution,...(reference?{reference}:{})});
    });
}
