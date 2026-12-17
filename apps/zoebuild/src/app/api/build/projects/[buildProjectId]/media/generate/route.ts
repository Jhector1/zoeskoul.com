import {authorizeLocalMediaRecovery,readMediaRequestBody} from "@/lib/build/zoeMediaHttp";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {handleMediaError,mediaJson,requirePrivateMediaReadBudget} from "@/lib/build/privateBuildMediaHttp";
import {MediaGenerationError} from "@/lib/build/zoeMediaGeneration";
import {creditMediaRouteError} from "@/lib/build/v1LocalCreditMediaAdmission";
import {generateZoeProjectImage} from "@/lib/build/zoeProjectImageGeneration";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=240;
type Params={params:Promise<{buildProjectId:string}>};
function error(id:string,original:unknown){
  const e=creditMediaRouteError(original)??original;
  return e instanceof MediaGenerationError?mediaJson(id,{ok:false,code:e.code},e.status):handleMediaError(id,e);
}
function visible(job:{id:string;state:string;assetId:string}){
  return {id:job.id,state:job.state,...(job.state==="completed"?{assetId:job.assetId}:{})};
}
export async function GET(req:Request,ctx:Params){
  const id=crypto.randomUUID();
  try {
    const projectId=(await ctx.params).buildProjectId;
    const {scope,userId}=await authorizeLocalMediaRecovery(req,projectId);
    await requirePrivateMediaReadBudget(userId,scope.buildProjectId);
    const jobs=await prisma.buildMediaGenerationJob.findMany({where:{ownerId:userId,buildProjectId:scope.buildProjectId,kind:"image",funding:"credit-metered"},orderBy:{createdAt:"desc"},take:5});
    return mediaJson(id,{ok:true,jobs:jobs.map(visible)});
  }catch(e){return error(id,e);}
}
export async function POST(req:Request,ctx:Params){
  const id=crypto.randomUUID();
  try {
    const job=await generateZoeProjectImage(req,(await ctx.params).buildProjectId,()=>readMediaRequestBody(req));
    return mediaJson(id,{ok:true,job:visible(job)},job.state==="completed"?200:202);
  }catch(e){return error(id,e);}
}
