import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@zoeskoul/db";

// A stable feature vocabulary, not an authorization or a commercial catalog.
export const BUILDER_CAPABILITY_KEYS = ["chat", "website", "image", "video", "full_stack", "database", "publish", "custom_domain", "team", "advanced_deploy", "ai_edit", "live_preview"] as const;
export const BUILDER_CAPABILITY_PLANS = ["free", "basic", "intermediate", "advanced"] as const;
export type BuilderCapabilityKey = typeof BUILDER_CAPABILITY_KEYS[number];
export type BuilderCapabilityPlan = typeof BUILDER_CAPABILITY_PLANS[number];
export type CapabilitySwitches = Readonly<Record<BuilderCapabilityKey, boolean>>;
export type BuilderCapabilityConfiguration = Readonly<{
  schemaVersion: 1;
  global: CapabilitySwitches;
  plans: Readonly<Record<BuilderCapabilityPlan, CapabilitySwitches>>;
}>;
export type BuilderCapabilityRevision = Readonly<{id:string; configuration:BuilderCapabilityConfiguration}>;
const product = "builder_ai";
const invalid = () => { throw Error("BUILDER_CAPABILITY_CONFIGURATION_INVALID"); };
function exact(value:unknown, keys:readonly string[]):Record<string,unknown> {
  if(!value || typeof value!=="object" || Array.isArray(value) ||
     Object.keys(value).length!==keys.length || keys.some(k=>!Object.prototype.hasOwnProperty.call(value,k))) return invalid();
  return value as Record<string,unknown>;
}
function switches(value:unknown):CapabilitySwitches {
  const record=exact(value,BUILDER_CAPABILITY_KEYS);
  for(const key of BUILDER_CAPABILITY_KEYS) if(typeof record[key]!=="boolean") return invalid();
  return Object.freeze(Object.fromEntries(BUILDER_CAPABILITY_KEYS.map(k=>[k,record[k]])) as Record<BuilderCapabilityKey,boolean>);
}
/** Strict validation. Unknown/missing keys fail closed; no truthy coercion. */
export function parseBuilderCapabilityConfiguration(value:unknown):BuilderCapabilityConfiguration {
  const record=exact(value,["schemaVersion","global","plans"]);
  if(record.schemaVersion!==1) return invalid();
  const plans=exact(record.plans,BUILDER_CAPABILITY_PLANS);
  return Object.freeze({schemaVersion:1,global:switches(record.global),plans:Object.freeze(Object.fromEntries(BUILDER_CAPABILITY_PLANS.map(p=>[p,switches(plans[p])])) as Record<BuilderCapabilityPlan,CapabilitySwitches>)});
}
/** Configuration is one prerequisite, never proof of eligibility, payment,
 * implementation readiness, project ownership, balance or metering. */
export function builderCapabilityConfigured(configuration:BuilderCapabilityConfiguration,plan:BuilderCapabilityPlan,feature:BuilderCapabilityKey):boolean {
  return configuration.global[feature]===true && configuration.plans[plan]?.[feature]===true;
}
export function resolveBuilderCapability(input:{configuration:BuilderCapabilityConfiguration;plan:BuilderCapabilityPlan;feature:BuilderCapabilityKey;eligible:boolean;operationReady:boolean}):boolean {
  return input.eligible===true && input.operationReady===true && builderCapabilityConfigured(input.configuration,input.plan,input.feature);
}
/** Single coherent active revision read; no mutable process cache. */
export async function readBuilderCapabilityRevision(client:Pick<PrismaClient,"$queryRaw">):Promise<BuilderCapabilityRevision> {
  const rows=await client.$queryRaw<Array<{id:string;configuration:unknown}>>`
    SELECT r.id,r.configuration FROM "PlatformCapabilityPolicyHead" h
    JOIN "PlatformCapabilityPolicyRevision" r ON r.product=h.product AND r.id=h."revisionId"
    WHERE h.product=${product}`;
  if(rows.length!==1 || !rows[0]?.id) throw Error("BUILDER_CAPABILITY_POLICY_UNAVAILABLE");
  return {id:rows[0].id,configuration:parseBuilderCapabilityConfiguration(rows[0].configuration)};
}
export type BuilderCapabilityHistoryEntry = BuilderCapabilityRevision & Readonly<{publishedBy:string;createdAt:string}>;
/** Bounded history for authorized operators. Restoring a revision is a new publication. */
export async function listBuilderCapabilityHistory(client:Pick<PrismaClient,"$queryRaw">):Promise<BuilderCapabilityHistoryEntry[]> {
  const rows=await client.$queryRaw<Array<{id:string;configuration:unknown;publishedBy:string;createdAt:Date}>>`
    SELECT id,configuration,"publishedBy","createdAt" FROM "PlatformCapabilityPolicyRevision"
    WHERE product=${product} ORDER BY "createdAt" DESC,id DESC LIMIT 20`;
  return rows.map(row=>({id:row.id,configuration:parseBuilderCapabilityConfiguration(row.configuration),publishedBy:row.publishedBy,createdAt:row.createdAt.toISOString()}));
}
/** Trusted operator service. Callers MUST authorize the actor independently.
 * No unauthenticated mutation endpoint. Compare-and-swap prevents lost updates;
 * immutable revisions preserve audit history. Does not mutate money or grants. */
export async function publishBuilderCapabilityRevision(input:{client:PrismaClient;expectedRevisionId:string;actorId:string;configuration:unknown}):Promise<BuilderCapabilityRevision> {
  const configuration=parseBuilderCapabilityConfiguration(input.configuration);
  if(!input.expectedRevisionId.trim() || input.expectedRevisionId.length>64 || !input.actorId.trim() || input.actorId.length>160) throw Error("BUILDER_CAPABILITY_PUBLICATION_INVALID");
  const id=randomUUID();
  return input.client.$transaction(async tx=>{
    await tx.$executeRaw`INSERT INTO "PlatformCapabilityPolicyRevision" (id,product,configuration,"publishedBy") VALUES (${id},${product},${JSON.stringify(configuration)}::jsonb,${input.actorId})`;
    const updated=await tx.$executeRaw`UPDATE "PlatformCapabilityPolicyHead" SET "revisionId"=${id} WHERE product=${product} AND "revisionId"=${input.expectedRevisionId}`;
    if(updated!==1) throw Error("BUILDER_CAPABILITY_REVISION_CONFLICT");
    return {id,configuration};
  });
}
