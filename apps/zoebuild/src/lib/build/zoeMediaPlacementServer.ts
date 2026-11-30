import "server-only";
import {createHash,randomUUID} from "node:crypto";
import {readPrivateBuildMediaImage,readPrivateBuildMediaPlacementVariants} from "@zoeskoul/build-application";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {MAX_APPLICATION_IMAGE_BYTES} from "../../components/builder/projectMediaApplicationImport";
import {privateMediaPath} from "../../components/builder/projectMediaClient";
import {createPrismaBuildMediaCatalog} from "./prismaBuildMediaCatalog";
import {createZoeBuildPrivateR2ObjectStore,createZoeBuildPrivateR2VariantStore} from "./cloudflareR2MediaServer";
import {requirePrivateMediaReadBudget} from "./privateBuildMediaHttp";
import {mediaPilotEnabled} from "./zoeMediaImagePilot";
import {zoeMediaPlacementPath,stageVerifiedZoeMediaPlacement,type ZoeMediaPlacementReceipt} from "./zoeMediaPlacement";
import {createPrismaBuildMediaVariantCatalog} from "./prismaBuildMediaVariantCatalog";
import {videoPilotEnabled} from "./zoeMediaVideoPilot";
import {isZoeVideoPlacementUsage,isZoeImagePlacementUsage,isZoeReferencePlacementUsage,makeZoeReferencePlacementReferences} from "./zoeVideoReferencePlacement";
import {ZoeEditInputError} from "./zoeTargetedSourceEdit";

/** Stage cached logical references or a legacy verified PNG. No source write or provider call. */
export async function stageZoeMediaPlacement(input:{userId:string;buildProjectId:string;assetId:unknown;usage?:unknown;workspace:WorkspaceStateV2}):Promise<{workspace:WorkspaceStateV2;receipt:ZoeMediaPlacementReceipt}> {
  if(input.usage!==undefined){
    const refuse=()=>new ZoeEditInputError("BUILD_EDIT_INVALID","The selected media or its optimized variants are unavailable. No website change was saved.");
    if(!isZoeReferencePlacementUsage(input.usage)||process.platform!=="darwin"||process.env.ZOEBUILD_MEDIA_PREVIEW_REFERENCES_ENABLED!=="1"||typeof input.assetId!=="string"||!/^asset_[a-f0-9]{32}$/.test(input.assetId))throw refuse();
    if(isZoeVideoPlacementUsage(input.usage)&&(!videoPilotEnabled(process.env,input.userId)||process.env.ZOEBUILD_MEDIA_VIDEO_PLACEMENT_ENABLED!=="1"))throw refuse();
    if(isZoeImagePlacementUsage(input.usage)&&(!mediaPilotEnabled(process.env,input.userId)||process.env.ZOEBUILD_MEDIA_IMAGE_REFERENCE_PLACEMENT_ENABLED!=="1"))throw refuse();
    try {
      await requirePrivateMediaReadBudget(input.userId,input.buildProjectId);
      const bound=createPrismaBuildMediaCatalog();
      const variants=await readPrivateBuildMediaPlacementVariants({actorUserId:input.userId,buildProjectId:input.buildProjectId,assetId:input.assetId,usage:input.usage,ownership:bound.ownership,catalog:bound.catalog,store:createZoeBuildPrivateR2ObjectStore(),variants:createPrismaBuildMediaVariantCatalog(),variantStore:createZoeBuildPrivateR2VariantStore()});
      if(!variants)throw refuse();
      const refs=makeZoeReferencePlacementReferences(input.assetId,input.usage,variants.map(v=>v.variant));
      return {workspace:input.workspace,receipt:{assetId:input.assetId,path:refs[0]!.path,checksum:`sha256:${refs[0]!.sha256}`,usage:input.usage,references:refs.map(ref=>ref.path)}};
    }catch{throw refuse();}
  }
  const refuse=()=>new ZoeEditInputError("BUILD_EDIT_INVALID","The requested generated PNG could not be prepared for placement. The website is unchanged.");
  if(process.platform!=="darwin" || !mediaPilotEnabled(process.env,input.userId) || typeof input.assetId!=="string" || !/^asset_[a-f0-9]{32}$/.test(input.assetId))throw refuse();
  const assetId=input.assetId,path=zoeMediaPlacementPath(assetId);
  await requirePrivateMediaReadBudget(input.userId,input.buildProjectId);
  const bound=createPrismaBuildMediaCatalog();
  const image=await readPrivateBuildMediaImage({actorUserId:input.userId,buildProjectId:input.buildProjectId,ownership:bound.ownership,assetId,catalog:bound.catalog,store:createZoeBuildPrivateR2ObjectStore()});
  if(!image || image.asset.id!==assetId || image.asset.origin!=="generated" || image.asset.mimeType!=="image/png" || image.bytes.byteLength!==image.asset.byteLength || image.bytes.byteLength<1 || image.bytes.byteLength>MAX_APPLICATION_IMAGE_BYTES)throw refuse();
  const checksum=`sha256:${createHash("sha256").update(image.bytes).digest("hex")}`;
  const base64=Buffer.from(image.bytes).toString("base64");
  // Reuse only exact existing imports; reject collisions instead of replacing.
  try {
    const workspace=stageVerifiedZoeMediaPlacement({source:input.workspace,asset:{id:assetId,kind:"image",origin:"generated",mimeType:"image/png",width:image.asset.width,height:image.asset.height,byteLength:image.asset.byteLength,altText:image.asset.altText,previewPath:privateMediaPath(input.buildProjectId,assetId)},base64,checksum,timestamp:Date.now(),newFolderId:randomUUID});
    return {workspace,receipt:{assetId,path,checksum}};
  } catch {throw refuse();}
}
