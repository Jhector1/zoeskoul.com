import "server-only";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {readBuilderPaidAccess,type BuilderPaidAccess} from "@zoeskoul/platform-server/billing/platformBuilderPaidAccess";
import {readBuilderCapabilityRevision,resolveBuilderCapability,type BuilderCapabilityConfiguration} from "@zoeskoul/platform-server/billing/platformCapabilityPolicy";
import type {V1Capability} from "./v1PlanCapabilityPolicy";

export type BuilderCapability=V1Capability|"ai_edit";
export type BuilderCapabilityDenial=Readonly<{code:"BUILDER_V1_FEATURE_NOT_INCLUDED"|"BUILDER_V1_ACCESS_UNAVAILABLE";status:403|503}>;
export type BuilderCapabilityScope=
 | Readonly<{kind:"unavailable"}>
 | Readonly<{kind:"paid_policy";access:BuilderPaidAccess|null;configuration?:BuilderCapabilityConfiguration}>;

/** Read the immutable paid-period proof and the active database capability
 * revision for every environment. Configuration never substitutes for payment,
 * ownership, operation readiness, credits or resource capacity. */
export async function readV1CapabilityScope(userId:string):Promise<BuilderCapabilityScope>{
 if(!userId.trim())return {kind:"unavailable"};
 try{
  const access=await readBuilderPaidAccess({client:prisma,userId});
  if(!access)return {kind:"paid_policy",access:null};
  const configuration=(await readBuilderCapabilityRevision(prisma)).configuration;
  return {kind:"paid_policy",access,configuration};
 }catch{return {kind:"unavailable"};}
}

export function checkV1CapabilityScope(scope:BuilderCapabilityScope,feature:BuilderCapability):BuilderCapabilityDenial|null{
 if(scope.kind==="unavailable")return {code:"BUILDER_V1_ACCESS_UNAVAILABLE",status:503};
 if(!scope.access||!scope.configuration||!resolveBuilderCapability({configuration:scope.configuration,plan:scope.access.packageKey,feature,eligible:true,operationReady:true}))
  return {code:"BUILDER_V1_FEATURE_NOT_INCLUDED",status:403};
 return null;
}

export async function checkV1Feature(userId:string,feature:BuilderCapability):Promise<BuilderCapabilityDenial|null>{
 return checkV1CapabilityScope(await readV1CapabilityScope(userId),feature);
}
