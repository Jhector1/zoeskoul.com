import {planBuildMediaOptimization} from "@zoeskoul/build-contracts";
import {authorizeBuildMediaOwner,readPrivateBuildMedia,readPrivateBuildMediaForLocalVariant,BuildMediaStorageError} from "./projectMediaStorage";
import {readPrivateBuildMediaVariant,commitPrivateBuildMediaVariant,type BuildMediaVariantRecord} from "./projectMediaVariants";
import type {BuildMediaOptimizationProvider} from "./cloudflareMediaOptimizer";

/** A durable, non-expiring spend reservation. An uncertain request is never retried automatically. */
export type BuildMediaOptimizationClaim=Readonly<{identity:string;ownerId:string;buildProjectId:string;sourceAssetId:string;sourceSha256:string;profileId:string}>;
export interface BuildMediaOptimizationClaims {
  reserve(claim:BuildMediaOptimizationClaim):Promise<boolean>;
  settle(identity:string,state:"ready"|"uncertain"):Promise<void>;
}
type Input=Omit<Parameters<typeof commitPrivateBuildMediaVariant>[0],"candidate">&Readonly<{
  provider:BuildMediaOptimizationProvider;
  /** Server-owned local, side-effect-free codec. Decode before reserving storage;
   * failed decoding must not leave an uncertain object-storage hold. */
  localOriginal?:true;
  claims:BuildMediaOptimizationClaims;
  /** Must fail closed on revoked entitlement, disabled pilot or unauthorized spend. */
  authorizeOptimization():Promise<void>;
}>;
export type EnsureBuildMediaVariantResult=Readonly<{state:"ready";variant:BuildMediaVariantRecord;reused:boolean}|{state:"reserved_or_blocked"}>;
/** Cache hits never spend. Claim before dispatch; no retries after uncertain provider outcome.
 * Caller must supply a durable reservation implementation, not an in-memory mutex. */
export async function ensurePrivateBuildMediaVariant(input:Input):Promise<EnsureBuildMediaVariantResult>{
  await input.authorizeOptimization();
  const cached=await readPrivateBuildMediaVariant(input);
  if(cached)return {state:"ready",variant:cached.variant,reused:true};
  const scope=await authorizeBuildMediaOwner(input);
  const original=await (input.localOriginal?readPrivateBuildMediaForLocalVariant(input):readPrivateBuildMedia(input));
  if(!original)throw new BuildMediaStorageError("BUILD_MEDIA_VARIANT_SOURCE_MISSING");
  const plan=planBuildMediaOptimization(original.asset,scope,input.profileId);
  const claim={identity:plan.variantIdentity,ownerId:scope.ownerId,buildProjectId:scope.buildProjectId,sourceAssetId:original.asset.id,sourceSha256:original.asset.sha256,profileId:plan.profileId};
  await input.authorizeOptimization();
  // Local decoding has no R2 mutation or provider charge. Precompute only for
  // the explicitly bound uploaded-original codec; remote providers retain the
  // original claim-before-dispatch ordering. Output is independently inspected
  // again during commit; no trusted bytes are exposed by this branch.
  const prepared=input.localOriginal?await input.provider.optimize({scope,source:original.asset,bytes:original.bytes,profileId:plan.profileId}):undefined;
  if(prepared){
    if(prepared.variantIdentity!==plan.variantIdentity||prepared.sourceSha256!==original.asset.sha256||prepared.profileId!==plan.profileId||prepared.mimeType!==plan.profile.mimeType||!(prepared.bytes instanceof Uint8Array)||prepared.bytes.length<1||prepared.bytes.length>=original.asset.byteLength||prepared.bytes.length>5*1024*1024)throw new BuildMediaStorageError("BUILD_MEDIA_VARIANT_CANDIDATE_INVALID");
    const inspected=await input.inspector.inspect(prepared.bytes,prepared.mimeType);
    if(inspected.mimeType!==plan.profile.mimeType||!inspected.width||!inspected.height||inspected.width>plan.width||inspected.height>plan.height||Math.abs(inspected.width/inspected.height/(original.asset.width!/original.asset.height!)-1)>0.025||inspected.durationMs!==null||inspected.hasAudio)throw new BuildMediaStorageError("BUILD_MEDIA_VARIANT_METADATA_INVALID");
    await input.authorizeOptimization();
  }
  if(!await input.claims.reserve(claim)){
    const winner=await readPrivateBuildMediaVariant(input);
    return winner?{state:"ready",variant:winner.variant,reused:true}:{state:"reserved_or_blocked"};
  }
  try{
    // Another trusted import may have populated the cache between lookup and reservation.
    const winner=await readPrivateBuildMediaVariant(input);
    if(winner){await input.claims.settle(claim.identity,"ready");return {state:"ready",variant:winner.variant,reused:true};}
    await input.authorizeOptimization();
    await authorizeBuildMediaOwner(input);
    const candidate=prepared??await input.provider.optimize({scope,source:original.asset,bytes:original.bytes,profileId:plan.profileId});
    await input.authorizeOptimization();
    const variant=await commitPrivateBuildMediaVariant({...input,candidate});
    await input.claims.settle(claim.identity,"ready");
    return {state:"ready",variant,reused:false};
  }catch(error){
    // A storage acknowledgement can be lost; a later read may find the ready row.
    // Never release the reservation or initiate another charge automatically.
    await input.claims.settle(claim.identity,"uncertain").catch(()=>undefined);
    throw error;
  }
}
