import {planBuildMediaOptimization} from "@zoeskoul/build-contracts";
import {authorizeBuildMediaOwner,readPrivateBuildMedia,BuildMediaStorageError} from "./projectMediaStorage";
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
  const original=await readPrivateBuildMedia(input);
  if(!original)throw new BuildMediaStorageError("BUILD_MEDIA_VARIANT_SOURCE_MISSING");
  const plan=planBuildMediaOptimization(original.asset,scope,input.profileId);
  const claim={identity:plan.variantIdentity,ownerId:scope.ownerId,buildProjectId:scope.buildProjectId,sourceAssetId:original.asset.id,sourceSha256:original.asset.sha256,profileId:plan.profileId};
  await input.authorizeOptimization();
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
    const candidate=await input.provider.optimize({scope,source:original.asset,bytes:original.bytes,profileId:plan.profileId});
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
