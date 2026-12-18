import "server-only";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {durableGenerationBinding} from "./zoeDurableGenerationGrant";
import {isZoeOperationUuid} from "./aiBillingOperationIdentity";
import {generateZoeProjectImage} from "./zoeProjectImageGeneration";
import {generateZoeProjectVideo} from "./zoeProjectVideoGeneration";
import {ZOE_OPENAI_IMAGE_MODEL} from "./zoeOpenAiImageGeneration";
import {ZOE_GEMINI_VIDEO_MODEL} from "./zoeGeminiVideoGeneration";
import {MediaGenerationError} from "./zoeMediaGeneration";
import {visibleVideoJob} from "./zoeVideoTransport";
import {zoeVideoChatReceipt} from "./zoeChatVideoGeneration";
import type {ZoeSemanticIntent} from "./zoeSemanticIntent";

type Scope=Readonly<{userId:string;projectId:string;operationId:string;sourceVersion:number}>;
type Fence=()=>Promise<void>;
type Receipt=Readonly<{ok:true;text:string}|{ok:false;text:string;code:"MEDIA_DISPATCH_UNCONFIRMED"}>;
type Job=Readonly<{id:string;assetId:string;state:string}>;
function requestIdentity(req:Request,scope:Scope){
  const bound=durableGenerationBinding(req);
  const prefix=`zb:edit:${scope.projectId}:`;
  const id=scope.operationId.slice(prefix.length);
  if(!bound||!Number.isSafeInteger(scope.sourceVersion)||scope.sourceVersion<0||
    bound.scope.sourceVersion!==scope.sourceVersion||bound.grant.body.baseVersion!==scope.sourceVersion||
    (scope.sourceVersion===0)!==(bound.grant.body.initialGeneration===true)||
    bound.grant.body.autoContinue!==true||bound.grant.route!=="intent"||bound.scope.userId!==scope.userId||bound.scope.projectId!==scope.projectId||bound.scope.operationId!==scope.operationId||
    scope.operationId!==prefix+id||!isZoeOperationUuid(id)||id!==id.toLowerCase())throw new MediaGenerationError("BUILD_FORBIDDEN",403);
  return id;
}
function receipt(kind:"image"|"video",id:string,job:Job):Receipt{
  if(job.id!==id||job.assetId!==`asset_${id.replaceAll("-","")}`)throw new MediaGenerationError("MEDIA_REQUEST_CONFLICT",409);
  if(kind==="video"){
    visibleVideoJob(job); // validate exact persisted identity and state, not a provider URL
    return {ok:true,text:zoeVideoChatReceipt(id)};
  }
  if(job.state==="completed")return {ok:true,text:`Generated image saved to project assets.\n\nAsset: ${job.assetId}\n\nApplication source is unchanged.`};
  if(!["dispatching","uncertain","failed"].includes(job.state))throw new MediaGenerationError("MEDIA_REQUEST_CONFLICT",409);
  return {ok:false,code:"MEDIA_DISPATCH_UNCONFIRMED",text:"Image generation was not confirmed. Review the previous media request before retrying. The provider may already have charged for the attempt. Application source is unchanged."};
}
/** A crash after the paid job claim must never lead to a different model
 * classification or provider start. The original globally unique logical
 * operation ID is also the existing media job ID, across worker epochs. */
export async function recoverDurableMediaIntent(req:Request,scope:Scope,check:Fence):Promise<Receipt|null>{
  const id=requestIdentity(req,scope);
  await check();
  const job=await prisma.buildMediaGenerationJob.findUnique({where:{id},select:{id:true,assetId:true,state:true,ownerId:true,buildProjectId:true,kind:true,funding:true,providerId:true,modelId:true}});
  await check();
  if(!job)return null;
  if(job.ownerId!==scope.userId||job.buildProjectId!==scope.projectId||job.funding!=="credit-metered"||
    !(job.kind==="image"&&job.providerId==="openai"&&job.modelId===ZOE_OPENAI_IMAGE_MODEL||job.kind==="video"&&job.providerId==="gemini"&&job.modelId===ZOE_GEMINI_VIDEO_MODEL))throw new MediaGenerationError("MEDIA_REQUEST_CONFLICT",409);
  return receipt(job.kind==="image"?"image":"video",id,job);
}
/** Only standalone media actions use these ports. Combined application image
 * generation remains the existing project-agent path. Placement and special
 * repair are not silently downgraded to a partial generation. */
export async function dispatchDurableMediaIntent(req:Request,scope:Scope,intent:ZoeSemanticIntent,check:Fence):Promise<Receipt|null>{
  const id=requestIdentity(req,scope);
  const agent={userId:scope.userId,checkExecution:check};
  if(intent.action==="generate_image"||intent.action==="edit_image"){
    if(!intent.image||intent.imagePlacement||intent.placementAssetId||intent.placementUsage||
      (intent.action==="edit_image"&&!intent.image.referenceAssetId)||(intent.action==="generate_image"&&intent.image.referenceAssetId))throw new MediaGenerationError("MEDIA_INPUT_INVALID",400);
    const image=intent.image;
    await check();
    const job=await generateZoeProjectImage(req,scope.projectId,async()=>({requestId:id,kind:"image",...image,quality:"low"}),agent);
    await check();
    return receipt("image",id,job);
  }
  if(intent.action==="generate_video"){
    if(!intent.video||intent.placementAssetId||intent.placementUsage)throw new MediaGenerationError("MEDIA_INPUT_INVALID",400);
    await check();
    const job=await generateZoeProjectVideo(req,scope.projectId,{requestId:id,kind:"video",...intent.video,resolution:intent.video.resolution??"720p"},agent);
    await check();
    return receipt("video",id,job);
  }
  return null;
}
