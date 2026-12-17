import {resolveZoeGeminiVideoKey} from "@/lib/build/zoeGeminiVideoCredential";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {enforceSameOriginPost} from "@zoeskoul/platform-server/http";
import {createZoeBuildPrivateR2ObjectStore} from "@/lib/build/cloudflareR2MediaServer";
import {handleMediaError,mediaJson,requirePrivateMediaReadBudget} from "@/lib/build/privateBuildMediaHttp";
import {authorizeLocalMediaRecovery,readMediaRequestBody} from "@/lib/build/zoeMediaHttp";
import {MediaGenerationError} from "@/lib/build/zoeMediaGeneration";
import {createZoeGeminiVideoProvider,ZOE_GEMINI_VIDEO_MODEL} from "@/lib/build/zoeGeminiVideoGeneration";
import {advanceAuthorizedCreditMeteredZoeVideo} from "@/lib/build/zoeVideoAuthorizedAdvance";
import {VIDEO_JOB_ID,visibleVideoJob,parseVideoPollCommand} from "@/lib/build/zoeVideoTransport";
import {creditMediaRouteError} from "@/lib/build/v1LocalCreditMediaAdmission";

import {generateZoeProjectVideo} from "@/lib/build/zoeProjectVideoGeneration";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=240;
type Params={params:Promise<{buildProjectId:string}>};
const error=(id:string,original:unknown)=>{const e=creditMediaRouteError(original)??original;return e instanceof MediaGenerationError?mediaJson(id,{ok:false,code:e.code,
  ...(e.status===429&&e.code==="MEDIA_VIDEO_DAILY_LIMIT"&&e.retryAt?{retryAt:e.retryAt}:{})},e.status):handleMediaError(id,e);};
const providerScope=(scope:{ownerId:string;buildProjectId:string})=>({...scope,providerId:"gemini",modelId:ZOE_GEMINI_VIDEO_MODEL});

// The database row, not a current environment flag or browser field, owns the
// funding identity. Keep the provider/model allowlist and project-owner scope.
const recoveryWhere=(scope:{ownerId:string;buildProjectId:string})=>({
  ...providerScope(scope),kind:"video",funding:"credit-metered",
});
async function readRecoveryJob(scope:{ownerId:string;buildProjectId:string},jobId:string){
  const job=await prisma.buildMediaGenerationJob.findFirst({where:{...recoveryWhere(scope),id:jobId}});
  if(!job||job.funding!=="credit-metered")throw new MediaGenerationError("BUILD_MEDIA_NOT_FOUND",404);
  return job;
}

/** Read-only status and recovery listing; never dispatches or polls a provider. */
export async function GET(req:Request,ctx:Params){
  const id=crypto.randomUUID();
  try{
    const {scope,userId}=await authorizeLocalMediaRecovery(req,(await ctx.params).buildProjectId);
    await requirePrivateMediaReadBudget(userId,scope.buildProjectId);
    const query=new URL(req.url).searchParams;
    if([...query.keys()].some(k=>k!=="jobId")||query.getAll("jobId").length>1)throw new MediaGenerationError("MEDIA_INPUT_INVALID",400);
    const jobId=query.get("jobId");
    if(jobId!==null){
      if(!VIDEO_JOB_ID.test(jobId))throw new MediaGenerationError("MEDIA_INPUT_INVALID",400);
      return mediaJson(id,{ok:true,job:visibleVideoJob(await readRecoveryJob(scope,jobId))});
    }
    const jobs=await prisma.buildMediaGenerationJob.findMany({where:recoveryWhere(scope),orderBy:{createdAt:"desc"},take:20});
    return mediaJson(id,{ok:true,jobs:jobs.map(visibleVideoJob)});
  }catch(e){return error(id,e);}
}

/** Metered starts use current ownership, entitlement and credit admission.
 * Recovery uses the persisted job identity and cannot start a new generation. A poll cannot create a generation job. */
export async function POST(req:Request,ctx:Params){
  const id=crypto.randomUUID();
  try{
    if(!enforceSameOriginPost(req))throw new MediaGenerationError("BUILD_FORBIDDEN",403);
    const body=await readMediaRequestBody(req);
    const pollId=parseVideoPollCommand(body);
    if(!pollId){
      const job=await generateZoeProjectVideo(req,(await ctx.params).buildProjectId,body);
      return mediaJson(id,{ok:true,job:visibleVideoJob(job)},job.state==="pending"||job.state==="dispatching"?202:200);
    }
    const authorized=await authorizeLocalMediaRecovery(req,(await ctx.params).buildProjectId);
    const {scope,bound,userId}=authorized;
    await requirePrivateMediaReadBudget(userId,scope.buildProjectId);
    const binding=providerScope(scope);
    const recovery=await readRecoveryJob(scope,pollId);
    if(recovery.state!=="pending")
      return mediaJson(id,{ok:true,job:visibleVideoJob(recovery)},recovery.state==="dispatching"?202:200);
    const key=resolveZoeGeminiVideoKey();
    if(!key)throw new MediaGenerationError("MEDIA_PROVIDER_UNAVAILABLE",503);
    const provider=createZoeGeminiVideoProvider({apiKey:key,model:binding.modelId});
    const store=createZoeBuildPrivateR2ObjectStore();
    const storage={actorUserId:userId,buildProjectId:scope.buildProjectId,ownership:bound.ownership,catalog:bound.catalog,store};
    const job=await advanceAuthorizedCreditMeteredZoeVideo({binding,storage,provider,pollId});
    return mediaJson(id,{ok:true,job:visibleVideoJob(job)},job.state==="pending"?202:200);
  }catch(e){return error(id,e);}
}
