import "server-only";
import type {BuildAccessSnapshot} from "@zoeskoul/build-application";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {readBuilderFreeMonth} from "@zoeskoul/platform-server/ai-credits/ledger";
import {readBuilderCapabilityRevision,resolveBuilderCapability} from "@zoeskoul/platform-server/billing/platformCapabilityPolicy";
import {readV1CapabilityScope,checkV1CapabilityScope,type BuilderCapabilityDenial} from "./v1FeatureAccess";

/** Commercial admission is separate from structural ownership and recovery.
 * Never put this gate in the journal reconciliation or backup reader. */
export async function checkV1DatabaseAuthoring(access:BuildAccessSnapshot):Promise<BuilderCapabilityDenial|null>{
  if(!access.userId)return {code:"BUILDER_V1_FEATURE_NOT_INCLUDED",status:403};
  if(access.entitlements.length>0){
    const scope=await readV1CapabilityScope(access.userId);
    return checkV1CapabilityScope(scope,"full_stack")??checkV1CapabilityScope(scope,"database");
  }
  try{
    const month=await readBuilderFreeMonth({client:prisma,userId:access.userId});
    const {configuration}=await readBuilderCapabilityRevision(prisma);
    return (["full_stack","database"] as const).every(feature=>resolveBuilderCapability({configuration,plan:"free",feature,eligible:month.kind==="active",operationReady:true}))?null:{code:"BUILDER_V1_FEATURE_NOT_INCLUDED",status:403};
  }catch{return {code:"BUILDER_V1_ACCESS_UNAVAILABLE",status:503};}
}
