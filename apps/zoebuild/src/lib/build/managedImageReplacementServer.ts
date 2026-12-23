import "server-only";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {readPrivateBuildMediaVariant,readPrivateBuildMedia,buildMediaOptimizationProfile,type BuildMediaOptimizationProfileId} from "@zoeskoul/build-application";
import {createPrismaManagedBinaryPort} from "./prismaManagedBinaryPort";
import {loadHydratedManagedBinaryRevision} from "./managedBinaryCommit";
import {readManagedBinaryR2Object} from "./managedBinaryR2Read";
import {createPrismaBuildMediaCatalog,requireWritableMediaProject} from "./prismaBuildMediaCatalog";
import {createPrismaBuildMediaVariantCatalog} from "./prismaBuildMediaVariantCatalog";
import {createZoeBuildPrivateR2ObjectStore,createZoeBuildPrivateR2VariantStore} from "./cloudflareR2MediaServer";
import {requirePrivateMediaReadBudget} from "./privateBuildMediaHttp";
import {prepareManagedNativeImageReplacement,readManagedImageReplacementBindings} from "./managedBinaryNativePlacement";
import {replacementMediaKind} from "./managedImageReplacementCommand";
import {managedSourceAssetIdentity} from "./managedSourceAssetLinks";
import {ManagedBinaryRevisionError,type ManagedBinaryScope} from "./managedBinaryRevision";
import {generalManagedProjectEligible,managedBinaryCatalogWritesEnabled} from "./managedBinaryPrismaPolicy";
import {parseBuildWorkspaceMutation} from "./buildWorkspaceMutation";
import {readManagedReplacementAsset,readManagedReplacementSource} from "./managedImageReplacementOrganization";
import {readForManagedReplacement} from "./managedImageReplacementReadRecovery";
import type {ManagedImageReplacementPromotion} from "./managedImageReplacementPromotion";

/** Worker preparation only. Read or prepare exact metered immutable variants
 * through the existing optimizer port, then verify their bytes again. No source
 * or library promotion occurs here. The durable worker verifies the candidate. */
export async function prepareOwnedManagedImageReplacement(input:Readonly<{scope:ManagedBinaryScope;baseVersion:number;sourceAssetId:string;replacementAssetId:string;operationId:string;ensureVariant?:(profileId:BuildMediaOptimizationProfileId)=>Promise<void>}>){
 const {scope,baseVersion,sourceAssetId,replacementAssetId,operationId}=input;
 const fail=(code:string):never=>{throw new ManagedBinaryRevisionError(code);};
 if(!managedBinaryCatalogWritesEnabled(scope)||!Number.isSafeInteger(baseVersion)||baseVersion<1||!/^asset_[a-f0-9]{32}$/.test(sourceAssetId)||!/^asset_[a-f0-9]{32}$/.test(replacementAssetId)||sourceAssetId===replacementAssetId||!/^[A-Za-z0-9_-]{4,128}$/.test(operationId))return fail("MANAGED_REPLACEMENT_PROMOTION_INVALID");
 await requireWritableMediaProject(prisma,scope);
 const head=await prisma.buildProject.findFirst({where:{id:scope.buildProjectId,status:{not:"archived"},codeProject:{ownerId:scope.ownerId,archivedAt:null,currentVersion:baseVersion}},select:{stackId:true,codeProject:{select:{visibility:true,shareToken:true}}}});
 if(!head||!generalManagedProjectEligible(head))return fail("MANAGED_REPLACEMENT_PROMOTION_BASE_CHANGED");
 const port=createPrismaManagedBinaryPort(prisma,{general:true,allowCatalogVariants:true});
 const existing=await port.readOwnedRevision({scope,sourceVersion:baseVersion});
 if(existing?.kind!=="managed")return fail("MANAGED_REPLACEMENT_LINKS_UNAVAILABLE");
 const linked=readManagedImageReplacementBindings({scope,previous:existing.revision,baseVersion,sourceAssetId});
 const [source,replacement]=await Promise.all([readManagedReplacementSource(prisma,scope,sourceAssetId),readManagedReplacementAsset(prisma,scope,replacementAssetId)]);
 if(source.mimeType!==replacement.mimeType||source.sha256===replacement.sha256||linked.some(b=>managedSourceAssetIdentity(b).sha256!==source.sha256)||existing.revision.bindings.some(b=>managedSourceAssetIdentity(b).assetId===replacementAssetId))return fail("MANAGED_REPLACEMENT_PROMOTION_ASSET_CHANGED");
 await readForManagedReplacement(()=>requirePrivateMediaReadBudget(scope.ownerId,scope.buildProjectId));
 const before=await loadHydratedManagedBinaryRevision({scope,sourceVersion:baseVersion,port,readObject:key=>readForManagedReplacement(()=>readManagedBinaryR2Object(key))});
 if(!before)return fail("MANAGED_REPLACEMENT_PROMOTION_BASE_CHANGED");
 const workspace=parseBuildWorkspaceMutation(before);
 const bound=createPrismaBuildMediaCatalog(),store=createZoeBuildPrivateR2ObjectStore(),variants=createPrismaBuildMediaVariantCatalog(),variantStore=createZoeBuildPrivateR2VariantStore();
 const selected:Parameters<typeof prepareManagedNativeImageReplacement>[0]["variants"][number][]=[];
 const kind=replacementMediaKind(replacement.mimeType);
 if(!kind)return fail("MANAGED_REPLACEMENT_LINKS_INVALID");
 for(const id of new Set(linked.flatMap(b=>b.variant?[b.variant.profileId]:[]))){
  if(buildMediaOptimizationProfile(id).sourceKind!==kind)return fail("MANAGED_REPLACEMENT_LINKS_INVALID");
  await readForManagedReplacement(()=>requirePrivateMediaReadBudget(scope.ownerId,scope.buildProjectId));
  const read=()=>readForManagedReplacement(()=>readPrivateBuildMediaVariant({actorUserId:scope.ownerId,buildProjectId:scope.buildProjectId,assetId:replacementAssetId,ownership:bound.ownership,catalog:bound.catalog,store,variants,variantStore,profileId:id as BuildMediaOptimizationProfileId}));
  let row=await read();
  if(!row&&kind==="image"&&input.ensureVariant){await input.ensureVariant(id as BuildMediaOptimizationProfileId);row=await read();}
  if(!row||row.variant.sourceSha256!==replacement.sha256)return fail("MANAGED_REPLACEMENT_VARIANTS_INCOMPLETE");
  selected.push(row);
 }
 let original:Parameters<typeof prepareManagedNativeImageReplacement>[0]["original"];
 if(linked.some(b=>!b.variant)){
  await readForManagedReplacement(()=>requirePrivateMediaReadBudget(scope.ownerId,scope.buildProjectId));
  const row=await readForManagedReplacement(()=>readPrivateBuildMedia({actorUserId:scope.ownerId,buildProjectId:scope.buildProjectId,assetId:replacementAssetId,ownership:bound.ownership,catalog:bound.catalog,store},kind));
  if(!row||row.asset.sha256!==replacement.sha256||row.asset.mimeType!==replacement.mimeType)return fail("MANAGED_REPLACEMENT_PROMOTION_ASSET_CHANGED");
  original={asset:{...scope,assetId:row.asset.id,objectKey:row.asset.objectKey,sha256:row.asset.sha256,mimeType:row.asset.mimeType,byteLength:row.asset.byteLength},bytes:row.bytes};
 }
 const candidate=prepareManagedNativeImageReplacement({scope,previous:existing.revision,baseVersion,workspace,sourceAssetId,replacementAssetId,variants:selected,original,timestamp:Date.now()});
 const promotion:ManagedImageReplacementPromotion={operationId,source,replacement};
 return {baseVersion,before:workspace,workspace:parseBuildWorkspaceMutation(candidate.workspace),verifiedVariants:candidate.verifiedVariants,promotion};
}
