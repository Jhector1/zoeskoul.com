import "server-only";
import {resolveZoeGeminiVideoKey} from "@/lib/build/zoeGeminiVideoCredential";
import {readPrivateBuildMediaImage} from "@zoeskoul/build-application";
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
    const key=resolveZoeGeminiVideoKey();if(!key)throw new MediaGenerationError("MEDIA_PROVIDER_UNAVAILABLE",503);
    const provider=createZoeGeminiVideoProvider({apiKey:key,model:binding.modelId});
    const store=createZoeBuildPrivateR2ObjectStore();
    const storage={actorUserId:userId,buildProjectId:scope.buildProjectId,ownership:bound.ownership,catalog:bound.catalog,store};
    const input=parseVideoGenerationInput(body);
    const {fundingScope,adminSupportByUserId,customerSupportActor}=await authorizeLocalCreditMediaStart(authorized,"video");
    let reference:ZoeMediaReference|undefined;
    if(input.referenceAssetId){
      const image=await readPrivateBuildMediaImage({...storage,assetId:input.referenceAssetId});
      const mime=image?.asset.mimeType;
      if(!image||image.bytes.length>5*1024*1024||image.bytes.length<12||(mime!=="image/png"&&mime!=="image/jpeg"&&mime!=="image/webp"))throw new MediaGenerationError("MEDIA_REFERENCE_INVALID",400);
      reference={mimeType:mime,bytes:image.bytes};
    }
    const port=createCreditMeteredVideoJobPort({...scope,modelId:binding.modelId,request:input,fundingScope,...(adminSupportByUserId?{adminSupportByUserId}:{}),...(customerSupportActor?{customerSupportActor}:{})});
    return startDurableVideoJob({...port,claim:async()=>{await agent?.checkExecution();return port.claim();}},async()=>{
      await agent?.checkExecution();
      return provider.start({kind:"video",prompt:input.prompt,aspectRatio:input.aspectRatio,durationSeconds:input.durationSeconds,resolution:input.resolution,...(reference?{reference}:{})});
    });
}
