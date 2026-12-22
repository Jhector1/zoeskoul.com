import "server-only";
import { ZOEBUILD_MEDIA_LIMITS } from "@zoeskoul/build-application";
import {createHash} from "node:crypto";
import {planBuildMediaOptimization,isBuildMediaRasterProcessingEligible,isLocalOriginalVariantSource,LOCAL_ORIGINAL_VARIANT_MAX_PIXELS,type BuildMediaOptimizationProvider,type BuildMediaVariantInspector} from "@zoeskoul/build-application";
import {generateZoeProjectImage} from "./zoeProjectImageGeneration";
import {ensureZoePrivateMediaVariant} from "./zoeMediaOptimizationServer";
import {makeZoeReferencePlacementReferences,type ZoeImagePlacementUsage} from "./zoeVideoReferencePlacement";
import {isZoeAgentImageIntent,type ZoeAgentImagePort} from "./zoeAgentMediaIntent";
import {isAiCreditShortage} from "../billing/creditShortage";
import {MediaGenerationError} from "./zoeMediaGeneration";
import {authorizeLocalCreditMedia,authorizeLocalCreditMediaStart,localCreditMediaProviderConfigured} from "./v1LocalCreditMediaAdmission";
import {resolveReviewedMediaQuote,resolveReviewedImageSettlementQuote,mediaPricingShape} from "./reviewedMediaPricing";
import {ZOE_OPENAI_IMAGE_MODEL} from "./zoeOpenAiImageGeneration";
import {managedBinaryCatalogWritesEnabled,managedBinaryWriteLane} from "./managedBinaryPrismaPolicy";
import type {MediaGenerationInput} from "./zoeMediaGeneration";
import {generalNativeMediaPlacementEnabled} from "./creditMediaDeploymentPolicy";

/** Fixed canonical request configuration. This is a request shape, not a price or
 * spend approval. No reference/edit generation is exposed by this tool. */
export function agentImageRequest(intent:Parameters<ZoeAgentImagePort>[0]):MediaGenerationInput {
  if(!isZoeAgentImageIntent(intent))throw Error("AGENT_MEDIA_INTENT_INVALID");
  return {requestId:intent.requestId,kind:"image",prompt:intent.prompt,aspectRatio:intent.aspectRatio,quality:"medium",background:"opaque"};
}

/** Local in-process codec adapter for the existing canonical optimizer port.
 * The existing shared planner, durable claim, independent validation, R2
 * readback and catalog settlement still own the operation. No external
 * optimizer billing or network request is introduced by this adapter. */
let largeRasterActive=false;
export const localAgentImageOptimizer:BuildMediaOptimizationProvider={async optimize(input){
  const plan=planBuildMediaOptimization(input.source,input.scope,input.profileId);
  const {profile}=plan;
  if((!["image-thumb-v1","image-card-v1","image-hero-v1"].includes(plan.profileId))||profile.sourceKind!=="image"||!["image/png","image/jpeg","image/webp"].includes(input.source.mimeType)||
    input.bytes.byteLength!==input.source.byteLength||input.bytes.byteLength>ZOEBUILD_MEDIA_LIMITS.optimizationBytes||
    createHash("sha256").update(input.bytes).digest("hex")!==input.source.sha256)throw Error("AGENT_MEDIA_OPTIMIZATION_SOURCE_INVALID");
  const large=!isBuildMediaRasterProcessingEligible(input.source.width,input.source.height);
  if(large){
    if(!isLocalOriginalVariantSource(input.source))throw Error("AGENT_MEDIA_OPTIMIZATION_SOURCE_INVALID");
    // The existing worker has an independently enforced cgroup memory limit.
    // Never admit large decoding on the public Web process, or concurrently
    // with another large decode in this worker. Headroom is a conservative
    // preflight, not an assertion of per-job peak memory.
    if(process.env.NODE_ENV==="production"&&(process.env.ZOEBUILD_GENERATION_WORKER_PROCESS!=="1"||typeof process.availableMemory!=="function"||process.availableMemory()<512*1024*1024))throw Error("AGENT_MEDIA_OPTIMIZATION_RESOURCE_UNAVAILABLE");
    if(largeRasterActive)throw Error("AGENT_MEDIA_OPTIMIZATION_RESOURCE_UNAVAILABLE");
    largeRasterActive=true;
  }
  try{
    const {default:sharp}=await import("sharp");
    const image=sharp(Buffer.from(input.bytes),{failOn:"warning",limitInputPixels:large?LOCAL_ORIGINAL_VARIANT_MAX_PIXELS:ZOEBUILD_MEDIA_LIMITS.rasterProcessingPixels,sequentialRead:true});
    try{
      const info=await image.metadata();
      if(info.format!==input.source.mimeType.slice(6)||(info.pages??1)!==1||info.width!==input.source.width||info.height!==input.source.height||(large&&info.depth!=="uchar"))throw Error("AGENT_MEDIA_OPTIMIZATION_SOURCE_INVALID");
      const bytes=await image.resize({width:plan.width,height:plan.height,fit:"inside",withoutEnlargement:true}).webp({quality:profile.quality}).timeout({seconds:30}).toBuffer();
      if(!bytes.length||bytes.length>5*1024*1024||bytes.length>=input.bytes.byteLength)throw Error("AGENT_MEDIA_OPTIMIZATION_OUTPUT_INVALID");
      return {variantIdentity:plan.variantIdentity,profileId:plan.profileId,sourceSha256:input.source.sha256,providerId:"sharp",mimeType:"image/webp",bytes,sha256:createHash("sha256").update(bytes).digest("hex")};
    }finally{image.destroy();}
  }finally{if(large)largeRasterActive=false;}
}};
const inspector:BuildMediaVariantInspector={async inspect(bytes,mimeType){
  if(mimeType!=="image/webp")throw Error("AGENT_MEDIA_OPTIMIZATION_OUTPUT_INVALID");
  const {inspectPrivateNativeRaster}=await import("./privateNativeRasterInspector");
  const raster=await inspectPrivateNativeRaster(bytes,mimeType);
  return {...raster,durationMs:null,hasAudio:false};
}};

export {inspector as localAgentImageVariantInspector};

type ImageScope=Readonly<{req:Request;userId:string;buildProjectId:string;checkExecution:()=>Promise<void>}>;
type PortInput=ImageScope & Readonly<{restored:boolean}>;
function agentImageScopeEnabled(input:ImageScope){
  const scope={ownerId:input.userId,buildProjectId:input.buildProjectId};
  return localCreditMediaProviderConfigured("image") &&
    generalNativeMediaPlacementEnabled(scope.buildProjectId) && managedBinaryCatalogWritesEnabled(scope) &&
    managedBinaryWriteLane(input.buildProjectId)==="general";
}
async function authorizeAgentImageScope(input:ImageScope,enabled:()=>boolean,code:string){
  await input.checkExecution();
  if(!enabled())throw Error(code);
  const authorized=await authorizeLocalCreditMedia(input.req,input.buildProjectId,"image");
  if(authorized.userId!==input.userId)throw Error(code);
  await authorizeLocalCreditMediaStart(authorized,"image");
  await input.checkExecution();
}
/** No route can call this through client-supplied identity. The existing
 * authenticated operation and job claim independently enforce the price,
 * funding, ownership, storage and provider receipt on every actual dispatch. */
export async function createZoeAgentImagePort(input:PortInput):Promise<ZoeAgentImagePort|undefined>{
  const enabled=()=>agentImageScopeEnabled(input);
  if(!enabled())return undefined;
  // New tasks expose the complete supported aspect-ratio set only when each
  // exact request shape has a current review and the usage rate is reviewed.
  // Recovery keeps the original tool schema; new claims still fail closed if
  // their review expired, while existing job claims can replay without a quote.
  if(!input.restored){
    const occurredAt=new Date();
    try{
      for(const aspectRatio of ["1:1","3:2","2:3"] as const){
        const shape=mediaPricingShape({requestId:"unused",kind:"image",prompt:"unused",aspectRatio,quality:"medium",background:"opaque"},ZOE_OPENAI_IMAGE_MODEL);
        const quote=resolveReviewedMediaQuote(shape,occurredAt);
        resolveReviewedImageSettlementQuote({pricingVersionId:quote.pricingVersionId,shape,createdAt:occurredAt});
      }
    }catch{return undefined;}
  }
  await input.checkExecution();
  const authorize=()=>authorizeAgentImageScope(input,enabled,"AGENT_MEDIA_GENERATION_UNAVAILABLE");
  try{await authorize();}catch(error){await input.checkExecution();if(input.restored)throw error;return undefined;}
  return async intent=>{
    await input.checkExecution();
    try{
      await authorize();
      const request=agentImageRequest(intent);
      // The canonical claim throws only before dispatch; after a successful
      // claim runMediaImageGeneration retains every unknown outcome as uncertain.
      // Never classify optimizer or provider failures as non-dispatch.
      let job:Awaited<ReturnType<typeof generateZoeProjectImage>>;
      try{job=await generateZoeProjectImage(input.req,input.buildProjectId,async()=>request,{userId:input.userId,checkExecution:input.checkExecution});}
      catch(error){
        await input.checkExecution();
        const reason=isAiCreditShortage(error)?"INSUFFICIENT_CREDITS":error instanceof MediaGenerationError&&error.code==="MEDIA_STORAGE_CAPACITY_REQUIRED"?"MEDIA_STORAGE_CAPACITY_REQUIRED":null;
        if(reason){console.info("[ZOE-AGENT-IMAGE-ADMISSION]",{projectId:input.buildProjectId,requestId:intent.requestId,reason});return {state:"not-dispatched",reason};}
        throw error;
      }
      if(job.id!==intent.requestId||job.assetId!==`asset_${intent.requestId.replaceAll("-","")}`||job.state!=="completed")return {state:"paused"};
      await authorize();
      const optimized=await ensureZoePrivateMediaVariant({userId:input.userId,buildProjectId:input.buildProjectId,assetId:job.assetId,profileId:intent.usage==="image-card"?"image-card-v1":"image-hero-v1",provider:localAgentImageOptimizer,inspector,creditImage:{request:input.req,requestId:intent.requestId,checkExecution:input.checkExecution}});
      if(optimized.state!=="ready")return {state:"paused"};
      await input.checkExecution();
      const [reference]=makeZoeReferencePlacementReferences(job.assetId,intent.usage,[optimized.variant]);
      if(!reference)return {state:"paused"};
      return {state:"ready",assetId:job.assetId,reference:reference.path};
    }catch{await input.checkExecution();return {state:"paused"};}
  };
}

/** Reuse the same authenticated optimizer, durable variant claim and storage
 * settlement for an existing completed credit-metered PNG. No generation port
 * is exposed, and no model-provided request/job identity is accepted. */
export type ZoeAgentExistingImageOptimizer=(assetId:string,usage:ZoeImagePlacementUsage)=>Promise<boolean>;
export async function createZoeAgentExistingImageOptimizer(input:ImageScope):Promise<ZoeAgentExistingImageOptimizer|undefined>{
  const scope={ownerId:input.userId,buildProjectId:input.buildProjectId};
  const enabled=()=>generalNativeMediaPlacementEnabled(input.buildProjectId)&&managedBinaryCatalogWritesEnabled(scope)&&managedBinaryWriteLane(input.buildProjectId)==="general";
  if(!enabled())return undefined;
  const authorize=async()=>{
    await input.checkExecution();
    if(!enabled())throw Error("AGENT_MEDIA_REUSE_UNAVAILABLE");
    const {requirePrivateMediaProject}=await import("./privateBuildMediaHttp");
    const authorized=await requirePrivateMediaProject(input.req,input.buildProjectId);
    if(authorized.userId!==input.userId)throw Error("AGENT_MEDIA_REUSE_UNAVAILABLE");
    await input.checkExecution();
  };
  try{await authorize();}catch{await input.checkExecution();return undefined;}
  return async(assetId,usage)=>{
    await input.checkExecution();
    if(!/^asset_[a-f0-9]{12}4[a-f0-9]{3}[89ab][a-f0-9]{15}$/.test(assetId)||
      (usage!=="image-card"&&usage!=="image-hero"))return false;
    const hex=assetId.slice(6);
    const requestId=[hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join("-");
    try{
      await authorize();
      const optimized=await ensureZoePrivateMediaVariant({userId:input.userId,buildProjectId:input.buildProjectId,assetId,
        profileId:usage==="image-card"?"image-card-v1":"image-hero-v1",provider:localAgentImageOptimizer,inspector,
        creditImage:{request:input.req,requestId,checkExecution:input.checkExecution,reuseExisting:true}});
      await input.checkExecution();
      return optimized.state==="ready";
    }catch{await input.checkExecution();return false;}
  };
}

/** Catalog selection can create a storage-metered local derivative of an
 * uploaded original. No image-provider credential or AI charge is needed. */
export async function createZoeAgentUploadedImageOptimizer(input:ImageScope):Promise<ZoeAgentExistingImageOptimizer|undefined>{
  if(!generalNativeMediaPlacementEnabled(input.buildProjectId))return undefined;
  await input.checkExecution();
  try{const {requirePrivateMediaProject}=await import("./privateBuildMediaHttp");const access=await requirePrivateMediaProject(input.req,input.buildProjectId);if(access.userId!==input.userId)return undefined;}
  catch{await input.checkExecution();return undefined;}
  return async(assetId,usage)=>{
    await input.checkExecution();
    if(!/^asset_[a-f0-9]{32}$/.test(assetId)||!(["image-card","image-hero"] as string[]).includes(usage))return false;
    try{
      const result=await ensureZoePrivateMediaVariant({userId:input.userId,buildProjectId:input.buildProjectId,assetId,profileId:usage==="image-card"?"image-card-v1":"image-hero-v1",provider:localAgentImageOptimizer,inspector,localOriginal:true,uploadedImage:{request:input.req,checkExecution:input.checkExecution}});
      await input.checkExecution();return result.state==="ready";
    }catch{await input.checkExecution();return false;}
  };
}
