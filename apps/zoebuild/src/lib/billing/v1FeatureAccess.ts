import "server-only";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {readBuilderPaidAccess,type BuilderPaidAccess} from "@zoeskoul/platform-server/billing/platformBuilderPaidAccess";
import {readBuilderCapabilityRevision,resolveBuilderCapability,type BuilderCapabilityConfiguration} from "@zoeskoul/platform-server/billing/platformCapabilityPolicy";
import {readBuilderFreeMonth} from "@zoeskoul/platform-server/ai-credits/ledger";
import {readZoeBuildOperationalConfiguration} from "@zoeskoul/platform-server/billing/platformOperationalPolicy";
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

/** Centralized server-side administrator commercial-entitlement override.
 * Authorized platform administrators are not restricted by customer
 * subscriptions, credit balances, storage quotas or plan capabilities.
 * Fail-closed: any read or policy failure returns false and never grants an
 * override. Physical resource admission, tenant isolation and extraction
 * safety remain enforced independently of this override. */
export async function isAdminEntitlementOverride(userId:string):Promise<boolean>{
 if(!userId.trim())return false;
 try{
  const config=await readZoeBuildOperationalConfiguration(prisma);
  if(config.adminEntitlementOverride!==true)return false;
  const user=await prisma.user.findUnique({where:{id:userId},select:{roles:true}});
  return Boolean(user?.roles.includes("admin"));
 }catch{return false;}
}

export async function checkV1Feature(userId:string,feature:BuilderCapability,actorId?:string):Promise<BuilderCapabilityDenial|null>{
 // Centralized administrator override: an administrator subject, or an
 // authenticated administrator operating inside a customer workspace, is not
 // restricted by commercial entitlements. The caller still enforces ownership,
 // provider readiness and physical resource admission.
 if(await isAdminEntitlementOverride(userId))return null;
 if(actorId && actorId!==userId && await isAdminEntitlementOverride(actorId))return null;
 const scope=await readV1CapabilityScope(userId);
 // Publishing, custom domain management and database runtime admission are not metered AI operations.
 // Eligible Free accounts follow the active global and plan policy even with an exhausted monthly balance.
 // Ownership, provider readiness, verified hostnames and runtime checks still apply at their callers.
 if((feature==="publish"||feature==="database"||feature==="full_stack"||feature==="custom_domain")&&scope.kind==="paid_policy"&&!scope.access){
  try{
   const month=await readBuilderFreeMonth({client:prisma,userId});
   const {configuration}=await readBuilderCapabilityRevision(prisma);
   return resolveBuilderCapability({configuration,plan:"free",feature,eligible:month.kind==="active"||month.kind==="eligible",operationReady:true})?null:{code:"BUILDER_V1_FEATURE_NOT_INCLUDED",status:403};
  }catch(error){
   const code=error&&typeof error==="object"&&"code" in error?error.code:null;
   return code==="V1_FREE_ELIGIBILITY_REQUIRED"||code==="V1_FREE_FUNDING_CONFLICT"||code==="V1_FREE_STORAGE_CONFLICT"?{code:"BUILDER_V1_FEATURE_NOT_INCLUDED",status:403}:{code:"BUILDER_V1_ACCESS_UNAVAILABLE",status:503};
  }
 }
 return checkV1CapabilityScope(scope,feature);
}
