import "server-only";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {ensurePrivateBuildMediaVariant,type BuildMediaOptimizationProvider,type BuildMediaVariantInspector,type BuildMediaOptimizationProfileId} from "@zoeskoul/build-application";
import {createPrismaBuildMediaCatalog} from "./prismaBuildMediaCatalog";
import {createPrismaBuildMediaVariantCatalog} from "./prismaBuildMediaVariantCatalog";
import {createPrismaBuildMediaOptimizationClaims} from "./prismaBuildMediaOptimizationClaims";
import {createZoeBuildPrivateR2ObjectStore,createZoeBuildPrivateR2VariantStore} from "./cloudflareR2MediaServer";
import {authorizeLocalCreditMedia,authorizeLocalCreditMediaStart} from "./v1LocalCreditMediaAdmission";
import {generalNativeMediaPlacementEnabled} from "./creditMediaDeploymentPolicy";
import {managedBinaryCatalogWritesEnabled,managedBinaryWriteLane} from "./managedBinaryPrismaPolicy";
import {zoeVideoPlacementProfiles,type ZoeVideoPlacementUsage} from "./zoeVideoReferencePlacement";

/** Trusted optimizer entry point. The credit lane proves project access and the completed source job. */
export async function ensureZoePrivateMediaVariant(input:{userId:string;buildProjectId:string;assetId:string;profileId:BuildMediaOptimizationProfileId;provider:BuildMediaOptimizationProvider;inspector:BuildMediaVariantInspector;creditImage?:Readonly<{request:Request;requestId:string;checkExecution:()=>Promise<void>;reuseExisting?:true}>;uploadedImage?:Readonly<{request:Request;checkExecution:()=>Promise<void>}>;uploadedVideo?:Readonly<{request:Request;checkExecution:()=>Promise<void>}>;creditVideo?:Readonly<{request:Request;requestId:string;checkExecution:()=>Promise<void>}>;manualReplacement?:Readonly<{checkExecution:()=>Promise<void>}>;localOriginal?:true;libraryThumbnail?:Readonly<{checkExecution:()=>Promise<void>}>}){
  if(input.localOriginal&&!(input.uploadedImage||input.libraryThumbnail))throw Error("MEDIA_OPTIMIZATION_NOT_ADMITTED");
  if(input.localOriginal){
    const {localAgentImageOptimizer}=await import("./zoeAgentImageExecution");
    if(input.provider!==localAgentImageOptimizer)throw Error("MEDIA_OPTIMIZATION_NOT_ADMITTED");
  }
  async function authorizeOptimization(){
    if(input.libraryThumbnail){
      const scope={ownerId:input.userId,buildProjectId:input.buildProjectId};
      const check=input.libraryThumbnail.checkExecution;
      if(!input.localOriginal||input.creditImage||input.creditVideo||input.uploadedImage||input.uploadedVideo||input.manualReplacement||input.profileId!=="image-thumb-v1"||process.env.ZOEBUILD_GENERATION_WORKER_PROCESS!=="1"||!generalNativeMediaPlacementEnabled(scope.buildProjectId)||!managedBinaryCatalogWritesEnabled(scope))throw Error("MEDIA_OPTIMIZATION_NOT_ADMITTED");
      await check();
      const source=await prisma.buildMediaAsset.findFirst({where:{...scope,id:input.assetId,kind:"image",origin:"uploaded",visibility:"private",state:"ready",trashedAt:null,buildProject:{status:{not:"archived"},codeProject:{ownerId:scope.ownerId,archivedAt:null}}},select:{id:true}});
      const {hasSettledUploadedImage}=await import("./zoeUploadedImage");
      if(!source||!await hasSettledUploadedImage(scope.ownerId,scope.buildProjectId,input.assetId))throw Error("MEDIA_OPTIMIZATION_UPLOAD_RECEIPT_REQUIRED");
      await check();return;
    }
    if(input.manualReplacement){
      const scope={ownerId:input.userId,buildProjectId:input.buildProjectId};
      const check=input.manualReplacement.checkExecution;
      if(input.creditImage||input.creditVideo||input.uploadedImage||input.uploadedVideo||!generalNativeMediaPlacementEnabled(scope.buildProjectId)||!managedBinaryCatalogWritesEnabled(scope)||managedBinaryWriteLane(scope.buildProjectId)!=="general"||!["image-card-v1","image-hero-v1"].includes(input.profileId))throw Error("MEDIA_OPTIMIZATION_NOT_ADMITTED");
      await check();
      const source=await prisma.buildMediaAsset.findFirst({where:{...scope,id:input.assetId,kind:"image",visibility:"private",state:"ready",trashedAt:null,buildProject:{status:{not:"archived"},codeProject:{ownerId:scope.ownerId,archivedAt:null}}},select:{origin:true}});
      if(!source)throw Error("MEDIA_OPTIMIZATION_NOT_ADMITTED");
      if(source.origin==="uploaded"){
        const {hasSettledUploadedImage}=await import("./zoeUploadedImage");
        if(!await hasSettledUploadedImage(scope.ownerId,scope.buildProjectId,input.assetId))throw Error("MEDIA_OPTIMIZATION_UPLOAD_RECEIPT_REQUIRED");
      }else if(source.origin!=="generated"||!await prisma.buildMediaGenerationJob.findFirst({where:{...scope,assetId:input.assetId,kind:"image",funding:"credit-metered",state:"completed",creditReservationId:{not:null},creditReservation:{is:{status:"settled" as const}}},select:{id:true}}))throw Error("MEDIA_OPTIMIZATION_COMPLETED_IMAGE_REQUIRED");
      await check();return;
    }
    if(input.uploadedVideo){
      const auth=input.uploadedVideo;
      const scope={ownerId:input.userId,buildProjectId:input.buildProjectId};
      if(input.creditVideo||input.creditImage||input.uploadedImage||!input.profileId.startsWith("video-")||!generalNativeMediaPlacementEnabled(input.buildProjectId)||!managedBinaryCatalogWritesEnabled(scope)||managedBinaryWriteLane(input.buildProjectId)!=="general")throw Error("MEDIA_OPTIMIZATION_NOT_ADMITTED");
      await auth.checkExecution();
      const {requirePrivateMediaProject}=await import("./privateBuildMediaHttp");
      const {hasSettledUploadedAsset}=await import("./zoeUploadedImage");
      const authorized=await requirePrivateMediaProject(auth.request,input.buildProjectId);
      if(authorized.userId!==input.userId||!await hasSettledUploadedAsset(input.userId,input.buildProjectId,input.assetId,"video"))throw Error("MEDIA_OPTIMIZATION_UPLOAD_RECEIPT_REQUIRED");
      await auth.checkExecution();return;
    }
    if(input.creditVideo){
      const auth=input.creditVideo;
      const scope={ownerId:input.userId,buildProjectId:input.buildProjectId};
      if(input.creditImage||input.uploadedImage||!input.profileId.startsWith("video-")||!generalNativeMediaPlacementEnabled(input.buildProjectId)||!managedBinaryCatalogWritesEnabled(scope)||managedBinaryWriteLane(input.buildProjectId)!=="general")throw Error("MEDIA_OPTIMIZATION_NOT_ADMITTED");
      await auth.checkExecution();
      // The source job is already settled. Reusing its bytes never admits another provider request.
      const {requirePrivateMediaProject}=await import("./privateBuildMediaHttp");
      const authorized=await requirePrivateMediaProject(auth.request,input.buildProjectId);
      if(authorized.userId!==input.userId)throw Error("MEDIA_OPTIMIZATION_ENTITLEMENT_REFUSED");
      if(input.assetId!==`asset_${auth.requestId.replaceAll("-","")}`||!await prisma.buildMediaGenerationJob.findFirst({where:{id:auth.requestId,assetId:input.assetId,ownerId:input.userId,buildProjectId:input.buildProjectId,kind:"video",funding:"credit-metered",state:"completed",creditReservationId:{not:null},creditReservation:{is:{status:"settled" as const}}},select:{id:true}}))throw Error("MEDIA_OPTIMIZATION_COMPLETED_VIDEO_REQUIRED");
      await auth.checkExecution();return;
    }
    if(input.uploadedImage){
      if(input.creditImage||!generalNativeMediaPlacementEnabled(input.buildProjectId)||!["image-card-v1","image-hero-v1"].includes(input.profileId))throw Error("MEDIA_OPTIMIZATION_NOT_ADMITTED");
      await input.uploadedImage.checkExecution();
      const {requirePrivateMediaProject}=await import("./privateBuildMediaHttp");
      const {hasSettledUploadedImage}=await import("./zoeUploadedImage");
      const authorized=await requirePrivateMediaProject(input.uploadedImage.request,input.buildProjectId);
      if(authorized.userId!==input.userId||!await hasSettledUploadedImage(input.userId,input.buildProjectId,input.assetId))throw Error("MEDIA_OPTIMIZATION_UPLOAD_RECEIPT_REQUIRED");
      await input.uploadedImage.checkExecution();return;
    }
    if(!input.creditImage || !generalNativeMediaPlacementEnabled(input.buildProjectId) ||
      (input.profileId!=="image-card-v1"&&input.profileId!=="image-hero-v1"))throw Error("MEDIA_OPTIMIZATION_NOT_ADMITTED");
    await input.creditImage.checkExecution();
    if(input.creditImage.reuseExisting===true){
      const {requirePrivateMediaProject}=await import("./privateBuildMediaHttp");
      const authorized=await requirePrivateMediaProject(input.creditImage.request,input.buildProjectId);
      if(authorized.userId!==input.userId)throw Error("MEDIA_OPTIMIZATION_ENTITLEMENT_REFUSED");
    }else{
      const authorized=await authorizeLocalCreditMedia(input.creditImage.request,input.buildProjectId,"image");
      if(authorized.userId!==input.userId)throw Error("MEDIA_OPTIMIZATION_ENTITLEMENT_REFUSED");
      await authorizeLocalCreditMediaStart(authorized,"image");
    }
    if(input.assetId!==`asset_${input.creditImage.requestId.replaceAll("-","")}` ||
      !await prisma.buildMediaGenerationJob.findFirst({where:{id:input.creditImage.requestId,assetId:input.assetId,ownerId:input.userId,buildProjectId:input.buildProjectId,kind:"image",funding:"credit-metered",state:"completed",creditReservationId:{not:null},
        ...(input.creditImage.reuseExisting===true?{creditReservation:{is:{status:"settled" as const}}}:{})},select:{id:true}}))
      throw Error("MEDIA_OPTIMIZATION_COMPLETED_IMAGE_REQUIRED");
    await input.creditImage.checkExecution();
  }
  await authorizeOptimization();
  const bound=createPrismaBuildMediaCatalog(input.creditVideo||input.uploadedVideo?"video":"image");
  return ensurePrivateBuildMediaVariant({actorUserId:input.userId,buildProjectId:input.buildProjectId,assetId:input.assetId,profileId:input.profileId,ownership:bound.ownership,catalog:bound.catalog,store:createZoeBuildPrivateR2ObjectStore(),variants:createPrismaBuildMediaVariantCatalog(input.userId),variantStore:createZoeBuildPrivateR2VariantStore(),claims:createPrismaBuildMediaOptimizationClaims(input.userId,input.buildProjectId),provider:input.provider,inspector:input.inspector,...(input.localOriginal?{localOriginal:true as const}:{}),authorizeOptimization});
}

/** Prepare the exact retained original under the current worker execution.
 * No generation job, credit reservation for AI, or replacement asset is created. */
export async function prepareZoeExistingVideoPlacement(input:Readonly<{request:Request;userId:string;buildProjectId:string;assetId:string;usage:ZoeVideoPlacementUsage;checkExecution:()=>Promise<void>}>):Promise<boolean>{
  await input.checkExecution();
  if(!/^asset_[a-f0-9]{32}$/.test(input.assetId))return false;
  const row=await prisma.buildMediaAsset.findFirst({where:{id:input.assetId,ownerId:input.userId,buildProjectId:input.buildProjectId,kind:"video",visibility:"private",state:"ready",trashedAt:null},select:{origin:true}});
  if(!row||!(row.origin==="uploaded"||row.origin==="generated"))return false;
  if(row.origin==="generated"&&!/^asset_[a-f0-9]{12}4[a-f0-9]{3}[89ab][a-f0-9]{15}$/.test(input.assetId))return false;
  const hex=input.assetId.slice(6);
  const requestId=[hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join("-");
  const {localVideoOptimizer,localVideoVariantInspector,checkLocalVideoCodec}=await import("./zoeLocalVideoCodec");
  await checkLocalVideoCodec(); // detect missing runtime before claiming any variant
  for(const profileId of zoeVideoPlacementProfiles(input.usage)){
    await input.checkExecution();
    const variant=await ensureZoePrivateMediaVariant({userId:input.userId,buildProjectId:input.buildProjectId,assetId:input.assetId,profileId,provider:localVideoOptimizer,inspector:localVideoVariantInspector,...(row.origin==="uploaded"?{uploadedVideo:{request:input.request,checkExecution:input.checkExecution}}:{creditVideo:{request:input.request,requestId,checkExecution:input.checkExecution}})});
    if(variant.state!=="ready")return false;
  }
  await input.checkExecution();return true;
}
