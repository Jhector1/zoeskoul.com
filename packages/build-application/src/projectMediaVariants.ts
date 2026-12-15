import {BUILD_MEDIA_OPTIMIZATION_MAX_BYTES,planBuildMediaOptimization,type BuildMediaOptimizationPlan,type BuildMediaOptimizationProfileId} from "@zoeskoul/build-contracts";
import {authorizeBuildMediaOwner,assertBuildMediaImageSignature,readPrivateBuildMedia,readPrivateBuildMediaForLocalVariant,BuildMediaStorageError,type BuildMediaPrivateObjectStore} from "./projectMediaStorage";
import type {BuildMediaOptimizationOutput} from "./cloudflareMediaOptimizer";

export type BuildMediaVariantRecord=Readonly<{
  identity:string;sourceAssetId:string;ownerId:string;buildProjectId:string;sourceSha256:string;
  profileId:string;providerId:string;objectKey:string;sha256:string;mimeType:string;byteLength:number;
  width:number;height:number;durationMs:number|null;hasAudio:boolean;
}>;
/** Private ready derivatives only; neither source assets nor public publication grants. */
export interface BuildMediaVariantRepository {
  find(identity:string):Promise<BuildMediaVariantRecord|null>;
  insertIfAbsent(record:BuildMediaVariantRecord):Promise<BuildMediaVariantRecord>;
}
export type BuildMediaVariantInspection=Readonly<{
  mimeType:string;width:number;height:number;durationMs:number|null;hasAudio:boolean;
  videoCodec?:string;audioCodec?:string;
}>;
export interface BuildMediaVariantInspector {
  inspect(bytes:Uint8Array,expectedMimeType:string):Promise<BuildMediaVariantInspection>;
}
type Input=Parameters<typeof readPrivateBuildMedia>[0]&Readonly<{
  profileId:BuildMediaOptimizationProfileId;variants:BuildMediaVariantRepository;variantStore:BuildMediaPrivateObjectStore;
}>;
const fail=(code:string):never=>{throw new BuildMediaStorageError(code);};
async function digest(bytes:Uint8Array){return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",Uint8Array.from(bytes).buffer)),b=>b.toString(16).padStart(2,"0")).join("");}
const sha=(s:string)=>/^[a-f0-9]{64}$/.test(s);
function checkRow(row:BuildMediaVariantRecord,plan:BuildMediaOptimizationPlan){
  const {source,profile,width,height,variantIdentity,profileId}=plan;
  if(row.identity!==variantIdentity||row.sourceAssetId!==source.id||row.ownerId!==source.scope.ownerId||row.buildProjectId!==source.scope.buildProjectId||row.sourceSha256!==source.sha256||row.profileId!==profileId||!sha(row.sha256)||row.objectKey!==`${variantIdentity}/${row.sha256}`||!/^[a-z][a-z0-9-]{1,63}$/.test(row.providerId)||row.mimeType!==profile.mimeType||!Number.isSafeInteger(row.byteLength)||row.byteLength<1||row.byteLength>BUILD_MEDIA_OPTIMIZATION_MAX_BYTES||row.byteLength>=source.byteLength||!Number.isSafeInteger(row.width)||!Number.isSafeInteger(row.height)||row.width<1||row.height<1||row.width>width||row.height>height||Math.abs(row.width/row.height/(source.width!/source.height!)-1)>0.025||typeof row.hasAudio!=="boolean")return fail("BUILD_MEDIA_VARIANT_METADATA_INVALID");
  if(profile.mimeType==="video/mp4"){
    if(row.width%2||row.height%2||row.durationMs===null||!Number.isSafeInteger(row.durationMs)||row.durationMs<1||Math.abs(row.durationMs-source.durationMs!)>250||(!profile.audio&&row.hasAudio))return fail("BUILD_MEDIA_VARIANT_METADATA_INVALID");
  }else if(row.durationMs!==null||row.hasAudio)return fail("BUILD_MEDIA_VARIANT_METADATA_INVALID");
  return row;
}
async function verifiedBytes(input:Input,row:BuildMediaVariantRecord,plan:BuildMediaOptimizationPlan){
  checkRow(row,plan);
  const bytes=await input.variantStore.read(row.objectKey);
  if(!bytes||bytes.length!==row.byteLength||await digest(bytes)!==row.sha256)return fail("BUILD_MEDIA_VARIANT_OBJECT_INTEGRITY");
  await authorizeBuildMediaOwner(input);
  return {variant:row,bytes:Uint8Array.from(bytes)};
}
async function authorizedPlan(input:Input){
  const scope=await authorizeBuildMediaOwner(input);
  const source=await input.catalog.find(scope,input.assetId);
  if(!source)return fail("BUILD_MEDIA_VARIANT_SOURCE_MISSING");
  if(source.id!==input.assetId)return fail("BUILD_MEDIA_VARIANT_SOURCE_MISMATCH");
  return planBuildMediaOptimization(source,scope,input.profileId);
}
/** Cache lookup never performs a transformation. It verifies private bytes on every read. */
export async function readPrivateBuildMediaVariant(input:Input){
  const plan=await authorizedPlan(input);
  const row=await input.variants.find(plan.variantIdentity);
  return row?verifiedBytes(input,row,plan):null;
}
/** Commit a trusted provider result only after source integrity and independent decoding.
 * The same profile is immutable: conflicting bytes never replace the winning row/object.
 * Paid dispatch coordination belongs to a separate durable lease before transformation. */
export async function commitPrivateBuildMediaVariant(input:Input&Readonly<{candidate:BuildMediaOptimizationOutput;inspector:BuildMediaVariantInspector;localOriginal?:true}>){
  const plan=await authorizedPlan(input);
  const {source,profile,variantIdentity,profileId}=plan;
  const candidate=input.candidate;
  if(candidate.variantIdentity!==variantIdentity||candidate.sourceSha256!==source.sha256||candidate.profileId!==profileId||candidate.mimeType!==profile.mimeType||!(candidate.bytes instanceof Uint8Array)||candidate.bytes.length<1||candidate.bytes.length>BUILD_MEDIA_OPTIMIZATION_MAX_BYTES||candidate.bytes.length>=source.byteLength||!sha(candidate.sha256))return fail("BUILD_MEDIA_VARIANT_CANDIDATE_INVALID");
  const bytes=Uint8Array.from(candidate.bytes);
  if(await digest(bytes)!==candidate.sha256)return fail("BUILD_MEDIA_VARIANT_CANDIDATE_INVALID");
  const previous=await input.variants.find(variantIdentity);
  if(previous){
    if(previous.sha256!==candidate.sha256||previous.providerId!==candidate.providerId)return fail("BUILD_MEDIA_VARIANT_IMMUTABLE_CONFLICT");
    return (await verifiedBytes(input,previous,plan)).variant;
  }
  const original=await (input.localOriginal?readPrivateBuildMediaForLocalVariant(input):readPrivateBuildMedia(input));
  if(!original||original.asset.sha256!==source.sha256||original.asset.id!==source.id)return fail("BUILD_MEDIA_VARIANT_SOURCE_MISMATCH");
  if(profile.mimeType==="video/mp4"){
    if(String.fromCharCode(...bytes.subarray(4,8))!=="ftyp")return fail("BUILD_MEDIA_VARIANT_SIGNATURE_INVALID");
  }else assertBuildMediaImageSignature(bytes,profile.mimeType);
  const meta=await input.inspector.inspect(Uint8Array.from(bytes),profile.mimeType);
  if(meta.mimeType!==profile.mimeType)return fail("BUILD_MEDIA_VARIANT_METADATA_INVALID");
  if(profile.mimeType==="video/mp4"){
    const sourceMeta=await input.inspector.inspect(original.bytes,source.mimeType);
    if(sourceMeta.mimeType!==source.mimeType||sourceMeta.width!==source.width||sourceMeta.height!==source.height||sourceMeta.durationMs===null||Math.abs(sourceMeta.durationMs-source.durationMs!)>250||meta.videoCodec!=="h264"||meta.hasAudio!==(profile.audio&&sourceMeta.hasAudio)||(meta.hasAudio&&meta.audioCodec!=="aac"))return fail("BUILD_MEDIA_VARIANT_METADATA_INVALID");
  }
  const record=checkRow({identity:variantIdentity,sourceAssetId:source.id,ownerId:source.scope.ownerId,buildProjectId:source.scope.buildProjectId,sourceSha256:source.sha256,profileId,providerId:candidate.providerId,objectKey:`${variantIdentity}/${candidate.sha256}`,sha256:candidate.sha256,mimeType:meta.mimeType,byteLength:bytes.length,width:meta.width,height:meta.height,durationMs:meta.durationMs,hasAudio:meta.hasAudio},plan);
  await authorizeBuildMediaOwner(input);
  const put=await input.variantStore.putIfAbsent({key:record.objectKey,bytes,mimeType:record.mimeType,sha256:record.sha256});
  if(put!=="created"&&put!=="already-exists")return fail("BUILD_MEDIA_VARIANT_STORE_RESULT_INVALID");
  // Verify persisted bytes even on a successful PUT before publishing catalog metadata.
  await verifiedBytes(input,record,plan);
  const committed=await input.variants.insertIfAbsent(record);
  checkRow(committed,plan);
  if((Object.keys(record) as (keyof BuildMediaVariantRecord)[]).some(key=>record[key]!==committed[key]))return fail("BUILD_MEDIA_VARIANT_IMMUTABLE_CONFLICT");
  await authorizeBuildMediaOwner(input);
  return committed;
}

/** Cache-only, all-or-nothing placement preparation. No optimization, writes or public URLs. */
export type BuildMediaPlacementUsage="image-card"|"image-hero"|"video-inline"|"video-background";
const placementProfiles:Readonly<Record<BuildMediaPlacementUsage,readonly BuildMediaOptimizationProfileId[]>>=Object.freeze({
  "image-card":["image-card-v1"],"image-hero":["image-hero-v1"],
  "video-inline":["video-desktop-v1","video-mobile-v1","video-poster-v1"],
  "video-background":["video-background-mobile-v1","video-poster-v1"],
});
export async function readPrivateBuildMediaPlacementVariants(input:Omit<Input,"profileId">&Readonly<{usage:BuildMediaPlacementUsage}>) {
  if(!Object.hasOwn(placementProfiles,input.usage))return fail("BUILD_MEDIA_PLACEMENT_USAGE_INVALID");
  const result:NonNullable<Awaited<ReturnType<typeof readPrivateBuildMediaVariant>>>[]=[];
  for(const profileId of placementProfiles[input.usage]){
    const variant=await readPrivateBuildMediaVariant({...input,profileId});
    if(!variant)return null;
    result.push(variant);
  }
  await authorizeBuildMediaOwner(input);
  return result;
}
