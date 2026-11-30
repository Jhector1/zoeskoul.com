import {authorizeMediaPilot,readMediaPilotBody} from "@/lib/build/zoeMediaPilotHttp";
import {ingestPrivateBuildMediaImage,readPrivateBuildMediaImage} from "@zoeskoul/build-application";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {claimMediaPilotJob} from "@/lib/build/zoeMediaPilotJobStore";
import {enforceSameOriginPost} from "@zoeskoul/platform-server/http";
import {createZoeBuildPrivateR2ObjectStore} from "@/lib/build/cloudflareR2MediaServer";
import {privatePngInspector} from "@/lib/build/privatePngInspector";
import {handleMediaError,mediaJson,requirePrivateMediaReadBudget} from "@/lib/build/privateBuildMediaHttp";
import {createZoeOpenAiImageProvider,ZOE_OPENAI_IMAGE_MODEL} from "@/lib/build/zoeOpenAiImageGeneration";
import {MEDIA_PILOT_DAILY_LIMIT,MediaPilotError,mediaPilotEnabled,mediaPilotFingerprint,parseMediaPilotInput,runMediaImagePilot} from "@/lib/build/zoeMediaImagePilot";
import type {ZoeMediaReference} from "@/lib/build/zoeMediaGenerationProvider";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=240;
type Params={params:Promise<{buildProjectId:string}>};
const day=()=>new Date().toISOString().slice(0,10);
function error(id:string,e:unknown){
  return e instanceof MediaPilotError?mediaJson(id,{ok:false,code:e.code},e.status):handleMediaError(id,e);
}
function visible(job:{id:string;state:string;assetId:string}){
  return {id:job.id,state:job.state,...(job.state==="completed"?{assetId:job.assetId}:{})};
}
export async function GET(req:Request,ctx:Params){
  const id=crypto.randomUUID();
  try {
    const {scope,userId}=await authorizeMediaPilot(req,(await ctx.params).buildProjectId,mediaPilotEnabled);
    await requirePrivateMediaReadBudget(userId,scope.buildProjectId);
    const [jobs,used]=await Promise.all([
      prisma.buildMediaGenerationJob.findMany({where:{ownerId:userId,buildProjectId:scope.buildProjectId},orderBy:{createdAt:"desc"},take:5}),
      prisma.buildMediaGenerationJob.count({where:{ownerId:userId,utcDay:day()}}),
    ]);
    return mediaJson(id,{ok:true,remaining:Math.max(0,MEDIA_PILOT_DAILY_LIMIT-used),jobs:jobs.map(visible)});
  }catch(e){return error(id,e);}
}
export async function POST(req:Request,ctx:Params){
  const id=crypto.randomUUID();
  try {
    if(!enforceSameOriginPost(req))throw new MediaPilotError("BUILD_FORBIDDEN",403);
    const {scope,bound,userId}=await authorizeMediaPilot(req,(await ctx.params).buildProjectId,mediaPilotEnabled);
    const input=parseMediaPilotInput(await readMediaPilotBody(req));
    const provider=createZoeOpenAiImageProvider({apiKey:process.env.OPENAI_API_KEY!,model:ZOE_OPENAI_IMAGE_MODEL});
    const fingerprint=mediaPilotFingerprint(input,provider.model);
    const store=createZoeBuildPrivateR2ObjectStore();
    let reference:ZoeMediaReference|undefined;
    if(input.referenceAssetId){
      await requirePrivateMediaReadBudget(userId,scope.buildProjectId);
      const image=await readPrivateBuildMediaImage({actorUserId:userId,buildProjectId:scope.buildProjectId,
        ownership:bound.ownership,assetId:input.referenceAssetId,catalog:bound.catalog,store});
      const mime=image?.asset.mimeType;
      if(!image || (mime!=="image/png"&&mime!=="image/jpeg"&&mime!=="image/webp"))
        throw new MediaPilotError("MEDIA_PILOT_REFERENCE_INVALID",400);
      reference={mimeType:mime,bytes:image.bytes};
    }
    const job=await runMediaImagePilot({
      claim:()=>claimMediaPilotJob({id:input.requestId,ownerId:userId,buildProjectId:scope.buildProjectId,
        kind:"image",providerId:provider.providerId,modelId:provider.model,fingerprint}),
      generate:()=>provider.start({kind:"image",prompt:input.prompt,aspectRatio:input.aspectRatio,
        quality:input.quality,background:input.background,...(reference?{reference}:{})}),
      ingest:async(assetId,bytes)=>{await ingestPrivateBuildMediaImage({actorUserId:userId,buildProjectId:scope.buildProjectId,
        ownership:bound.ownership,assetId,origin:"generated",providerId:provider.providerId,modelId:provider.model,
        bytes,altText:null,inspector:privatePngInspector,store,catalog:bound.catalog});},
      finish:async(jobId,state)=>{const result=await prisma.buildMediaGenerationJob.updateMany({where:{id:jobId,ownerId:userId,
        buildProjectId:scope.buildProjectId,state:"dispatching"},data:{state}});if(result.count!==1)throw Error("MEDIA_JOB_STATE_CONFLICT");},
    });
    return mediaJson(id,{ok:true,job:visible(job)},job.state==="completed"?200:202);
  }catch(e){return error(id,e);}
}
