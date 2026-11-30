import {readPrivateBuildMediaImage} from "@zoeskoul/build-application";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {enforceSameOriginPost} from "@zoeskoul/platform-server/http";
import {createZoeBuildPrivateR2ObjectStore} from "@/lib/build/cloudflareR2MediaServer";
import {handleMediaError,mediaJson,requirePrivateMediaReadBudget} from "@/lib/build/privateBuildMediaHttp";
import {authorizeMediaPilot,readMediaPilotBody} from "@/lib/build/zoeMediaPilotHttp";
import {MediaPilotError} from "@/lib/build/zoeMediaImagePilot";
import {videoPilotEnabled,parseVideoPilotInput,videoPilotFingerprint} from "@/lib/build/zoeMediaVideoPilot";
import {createZoeGeminiVideoProvider,ZOE_GEMINI_VIDEO_MODEL} from "@/lib/build/zoeGeminiVideoGeneration";
import {createVideoPilotJobPort,createVideoPilotPollPort} from "@/lib/build/zoeMediaPilotJobStore";
import {startDurableVideoJob} from "@/lib/build/zoeVideoJobLifecycle";
import {advanceAuthorizedZoeVideo} from "@/lib/build/zoeVideoAuthorizedAdvance";
import {VIDEO_JOB_ID,visibleVideoJob,parseVideoPollCommand} from "@/lib/build/zoeVideoPilotTransport";
import type {ZoeMediaReference} from "@/lib/build/zoeMediaGenerationProvider";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=240;
type Params={params:Promise<{buildProjectId:string}>};
const error=(id:string,e:unknown)=>e instanceof MediaPilotError?mediaJson(id,{ok:false,code:e.code,
  ...(e.status===429&&(e.code==="MEDIA_VIDEO_DAILY_LIMIT"||e.code==="MEDIA_PILOT_DAILY_LIMIT")&&e.retryAt?{retryAt:e.retryAt}:{})},e.status):handleMediaError(id,e);
const authorize=async(req:Request,ctx:Params)=>authorizeMediaPilot(req,(await ctx.params).buildProjectId,videoPilotEnabled);
const providerScope=(scope:{ownerId:string;buildProjectId:string})=>({...scope,providerId:"gemini",modelId:ZOE_GEMINI_VIDEO_MODEL});

/** Read-only status and recovery listing; never dispatches or polls a provider. */
export async function GET(req:Request,ctx:Params){
  const id=crypto.randomUUID();
  try{
    const {scope,userId}=await authorize(req,ctx);
    await requirePrivateMediaReadBudget(userId,scope.buildProjectId);
    const query=new URL(req.url).searchParams;
    if([...query.keys()].some(k=>k!=="jobId")||query.getAll("jobId").length>1)throw new MediaPilotError("MEDIA_PILOT_INPUT_INVALID",400);
    const jobId=query.get("jobId");
    const binding=providerScope(scope);
    if(jobId!==null){
      if(!VIDEO_JOB_ID.test(jobId))throw new MediaPilotError("MEDIA_PILOT_INPUT_INVALID",400);
      return mediaJson(id,{ok:true,job:visibleVideoJob(await createVideoPilotPollPort(binding).read(jobId))});
    }
    const jobs=await prisma.buildMediaGenerationJob.findMany({where:{...binding,kind:"video"},orderBy:{createdAt:"desc"},take:20});
    return mediaJson(id,{ok:true,jobs:jobs.map(visibleVideoJob)});
  }catch(e){return error(id,e);}
}

/** Paid start and read/import-only advance share owner, entitlement, local DB,
 * same-origin and quota gates. A poll cannot create a generation job. */
export async function POST(req:Request,ctx:Params){
  const id=crypto.randomUUID();
  try{
    if(!enforceSameOriginPost(req))throw new MediaPilotError("BUILD_FORBIDDEN",403);
    const {scope,bound,userId}=await authorize(req,ctx);
    await requirePrivateMediaReadBudget(userId,scope.buildProjectId);
    const body=await readMediaPilotBody(req);
    const pollId=parseVideoPollCommand(body);
    const binding=providerScope(scope);
    const provider=createZoeGeminiVideoProvider({apiKey:process.env.GEMINI_API_KEY!,model:binding.modelId});
    const store=createZoeBuildPrivateR2ObjectStore();
    const storage={actorUserId:userId,buildProjectId:scope.buildProjectId,ownership:bound.ownership,catalog:bound.catalog,store};
    if(pollId){
      const job=await advanceAuthorizedZoeVideo({binding,storage,provider,pollId});
      return mediaJson(id,{ok:true,job:visibleVideoJob(job)},job.state==="pending"?202:200);
    }
    const input=parseVideoPilotInput(body);
    let reference:ZoeMediaReference|undefined;
    if(input.referenceAssetId){
      const image=await readPrivateBuildMediaImage({...storage,assetId:input.referenceAssetId});
      const mime=image?.asset.mimeType;
      if(!image||image.bytes.length>5*1024*1024||image.bytes.length<12||(mime!=="image/png"&&mime!=="image/jpeg"&&mime!=="image/webp"))throw new MediaPilotError("MEDIA_PILOT_REFERENCE_INVALID",400);
      reference={mimeType:mime,bytes:image.bytes};
    }
    const port=createVideoPilotJobPort({...binding,id:input.requestId,kind:"video",aspectRatio:input.aspectRatio,durationSeconds:input.durationSeconds,fingerprint:videoPilotFingerprint(input,binding.modelId)});
    const job=await startDurableVideoJob(port,()=>provider.start({kind:"video",prompt:input.prompt,aspectRatio:input.aspectRatio,durationSeconds:input.durationSeconds,resolution:input.resolution,...(reference?{reference}:{})}));
    return mediaJson(id,{ok:true,job:visibleVideoJob(job)},job.state==="pending"||job.state==="dispatching"?202:200);
  }catch(e){return error(id,e);}
}
