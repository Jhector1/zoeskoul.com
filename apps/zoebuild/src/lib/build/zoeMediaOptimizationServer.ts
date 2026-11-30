import "server-only";
import {ensurePrivateBuildMediaVariant,resolveBuildAccess,type BuildMediaOptimizationProvider,type BuildMediaVariantInspector,type BuildMediaOptimizationProfileId} from "@zoeskoul/build-application";
import {createPrismaBuildMediaCatalog} from "./prismaBuildMediaCatalog";
import {createPrismaBuildMediaVariantCatalog} from "./prismaBuildMediaVariantCatalog";
import {createPrismaBuildMediaOptimizationClaims,requireLocalMediaOptimizationDatabase} from "./prismaBuildMediaOptimizationClaims";
import {createZoeBuildPrivateR2ObjectStore,createZoeBuildPrivateR2VariantStore} from "./cloudflareR2MediaServer";
import {loadBuildAccessSnapshot} from "./buildAccessSnapshot";

/** Trusted, explicit local pilot entry point only. No public route or chat dispatch. */
export async function ensureZoePrivateMediaVariant(input:{userId:string;buildProjectId:string;assetId:string;profileId:BuildMediaOptimizationProfileId;provider:BuildMediaOptimizationProvider;inspector:BuildMediaVariantInspector}){
  async function authorizeOptimization(){
    if(process.platform!=="darwin"||!['development','test'].includes(process.env.NODE_ENV??'')||process.env.ZOEBUILD_MEDIA_OPTIMIZATION_PILOT!=="1"||process.env.ZOEBUILD_MEDIA_PILOT_OWNER_ID!==input.userId||!input.userId||process.env.ZOEBUILD_AI_CREDITS_ENFORCEMENT==="required")throw Error("MEDIA_OPTIMIZATION_PILOT_DISABLED");
    await requireLocalMediaOptimizationDatabase(input.userId);
    const snapshot=await loadBuildAccessSnapshot(input.userId);
    if(snapshot.userId!==input.userId||!resolveBuildAccess(snapshot).canEditWithAi)throw Error("MEDIA_OPTIMIZATION_ENTITLEMENT_REFUSED");
  }
  await authorizeOptimization();
  const bound=createPrismaBuildMediaCatalog();
  return ensurePrivateBuildMediaVariant({actorUserId:input.userId,buildProjectId:input.buildProjectId,assetId:input.assetId,profileId:input.profileId,ownership:bound.ownership,catalog:bound.catalog,store:createZoeBuildPrivateR2ObjectStore(),variants:createPrismaBuildMediaVariantCatalog(),variantStore:createZoeBuildPrivateR2VariantStore(),claims:createPrismaBuildMediaOptimizationClaims(input.userId),provider:input.provider,inspector:input.inspector,authorizeOptimization});
}
