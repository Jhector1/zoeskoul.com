import "server-only";
import {generationImageReference} from "./generationImageReference";
import type {Grant} from "@zoeskoul/storage-client/protocol";
import {ingestPrivateBuildMediaImage} from "@zoeskoul/build-application";
import {createCreditMeteredImageJobPort} from "@/lib/build/zoeMediaJobStore";
import {enforceSameOriginPost} from "@zoeskoul/platform-server/http";
import {createZoeBuildPrivateR2ObjectStore} from "@/lib/build/cloudflareR2MediaServer";
import {privatePngInspector} from "@/lib/build/privatePngInspector";
import {requirePrivateMediaReadBudget} from "@/lib/build/privateBuildMediaHttp";
import {createZoeOpenAiImageProvider} from "@/lib/build/zoeOpenAiImageGeneration";
import {MediaGenerationError,parseMediaGenerationInput,runMediaImageGeneration} from "@/lib/build/zoeMediaGeneration";
import {authorizeLocalCreditMedia,authorizeLocalCreditMediaStart} from "@/lib/build/v1LocalCreditMediaAdmission";
import type {ZoeMediaReference} from "@/lib/build/zoeMediaGenerationProvider";

/** Canonical authenticated image generation operation for HTTP/chat and future
 * durable agent callers. The trusted Request supplies session authority; the
 * caller cannot select funding, provider, price, owner, or storage key. Read
 * the input only after admission. Job identity and settlement remain owned by
 * the existing exclusive generation job port. */
export async function generateZoeProjectImage(req:Request,projectId:string,readInput:()=>Promise<unknown>,agent?:Readonly<{userId:string;checkExecution:()=>Promise<void>}>){
    if(!enforceSameOriginPost(req))throw new MediaGenerationError("BUILD_FORBIDDEN",403);
    await agent?.checkExecution();
    const authorized=await authorizeLocalCreditMedia(req,projectId,"image");
    const {scope,bound,userId}=authorized;
    if(agent&&agent.userId!==userId)throw new MediaGenerationError("BUILD_FORBIDDEN",403);
    const {fundingScope,adminSupportByUserId,customerSupportActor}=await authorizeLocalCreditMediaStart(authorized,"image");
    const input=parseMediaGenerationInput(await readInput());

    const store=createZoeBuildPrivateR2ObjectStore();
    let reference:ZoeMediaReference|undefined,grant:Grant|undefined;
    if(input.referenceAssetId){
      await requirePrivateMediaReadBudget(userId,scope.buildProjectId);
      const access={actorUserId:userId,buildProjectId:scope.buildProjectId,
        ownership:bound.ownership,assetId:input.referenceAssetId,catalog:bound.catalog,store};
      ({reference,grant}=await generationImageReference(access,input.requestId,"image"));
    }
    const provider=createZoeOpenAiImageProvider({...scope,jobId:input.requestId,referenceAssetId:input.referenceAssetId,...(grant?{grant}:{})});
    const port=createCreditMeteredImageJobPort({...scope,modelId:provider.model,request:input,fundingScope,...(adminSupportByUserId?{adminSupportByUserId}:{}),...(customerSupportActor?{customerSupportActor}:{})});
    const job=await runMediaImageGeneration({...port,
      claim:async()=>{await agent?.checkExecution();return port.claim();},
      generate:async()=>{
        await agent?.checkExecution();
        const output=await provider.start({kind:"image",prompt:input.prompt,aspectRatio:input.aspectRatio,quality:input.quality,background:input.background,...(reference?{reference}:{})});
        return output;
      },
      ingest:async(assetId,bytes)=>{await ingestPrivateBuildMediaImage({actorUserId:userId,buildProjectId:scope.buildProjectId,
        ownership:bound.ownership,assetId,origin:"generated",providerId:provider.providerId,modelId:provider.model,
        bytes,altText:null,inspector:privatePngInspector,store,catalog:bound.catalog});},
    });
    return job;
}
