import "server-only";
import {ingestPrivateBuildMediaImage,readPrivateBuildMediaImage} from "@zoeskoul/build-application";
import {createCreditMeteredImageJobPort} from "@/lib/build/zoeMediaJobStore";
import {enforceSameOriginPost} from "@zoeskoul/platform-server/http";
import {createZoeBuildPrivateR2ObjectStore} from "@/lib/build/cloudflareR2MediaServer";
import {privatePngInspector} from "@/lib/build/privatePngInspector";
import {requirePrivateMediaReadBudget} from "@/lib/build/privateBuildMediaHttp";
import {createZoeOpenAiImageProvider,ZOE_OPENAI_IMAGE_MODEL} from "@/lib/build/zoeOpenAiImageGeneration";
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
    const provider=createZoeOpenAiImageProvider({apiKey:process.env.OPENAI_API_KEY!,model:ZOE_OPENAI_IMAGE_MODEL});
    const store=createZoeBuildPrivateR2ObjectStore();
    let reference:ZoeMediaReference|undefined;
    if(input.referenceAssetId){
      await requirePrivateMediaReadBudget(userId,scope.buildProjectId);
      const image=await readPrivateBuildMediaImage({actorUserId:userId,buildProjectId:scope.buildProjectId,
        ownership:bound.ownership,assetId:input.referenceAssetId,catalog:bound.catalog,store});
      const mime=image?.asset.mimeType;
      if(!image || (mime!=="image/png"&&mime!=="image/jpeg"&&mime!=="image/webp"))
        throw new MediaGenerationError("MEDIA_REFERENCE_INVALID",400);
      if(image.asset.origin==="uploaded"){
        const {hasSettledUploadedImage}=await import("./zoeUploadedImage");
        if(!await hasSettledUploadedImage(userId,scope.buildProjectId,input.referenceAssetId))throw new MediaGenerationError("MEDIA_REFERENCE_INVALID",409);
      }
      reference={mimeType:mime,bytes:image.bytes};
    }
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
