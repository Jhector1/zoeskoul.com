import { randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "@zoeskoul/db";

import {BUILDER_CAPABILITY_KEYS,BUILDER_CAPABILITY_PLANS,BUILDER_BRANDING_CAPABILITY_KEYS,builderPlanRemovesBranding} from "./platformCapabilityVocabulary";
export {BUILDER_CAPABILITY_KEYS,BUILDER_CAPABILITY_PLANS,BUILDER_BRANDING_CAPABILITY_KEYS} from "./platformCapabilityVocabulary";

export type BuilderCapabilityKey = typeof BUILDER_BRANDING_CAPABILITY_KEYS[number];
export type BuilderCapabilityPlan = typeof BUILDER_CAPABILITY_PLANS[number];
export type CapabilitySwitches = Readonly<Record<typeof BUILDER_CAPABILITY_KEYS[number], boolean> & {remove_branding?:boolean}>;
export type BuilderFeatureAvailability = Readonly<Record<typeof BUILDER_CAPABILITY_KEYS[number],"available"|"planned">>;
export type BuilderCapabilityConfiguration = Readonly<{
  schemaVersion: 1;
  /** Historical revisions have no rollout presentation; new Admin revisions persist it. */
  availability?: BuilderFeatureAvailability;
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
function switches(value:unknown,extended:boolean):CapabilitySwitches {
  const keys=extended?BUILDER_BRANDING_CAPABILITY_KEYS:BUILDER_CAPABILITY_KEYS;
  const record=exact(value,keys);
  for(const key of keys) if(typeof record[key]!=="boolean") return invalid();
  return Object.freeze(Object.fromEntries(keys.map(k=>[k,record[k]])) as CapabilitySwitches);
}
export function hasBuilderBrandingPolicy(configuration:BuilderCapabilityConfiguration):boolean {
  return configuration.global.remove_branding!==undefined;
}
/** Historical revisions retain their original shape. Admin can load them as
 * drafts with the initial paid-only branding defaults after coordinated rollout. */
export function withBuilderBrandingDefaults(configuration:BuilderCapabilityConfiguration):BuilderCapabilityConfiguration {
  if(hasBuilderBrandingPolicy(configuration))return configuration;
  return parseBuilderCapabilityConfiguration({schemaVersion:1,...(configuration.availability?{availability:configuration.availability}:{}),global:{...configuration.global,remove_branding:true},plans:Object.fromEntries(BUILDER_CAPABILITY_PLANS.map(plan=>[plan,{...configuration.plans[plan],remove_branding:builderPlanRemovesBranding(plan)}]))});
}
/** Strict validation. Unknown/missing keys fail closed; no truthy coercion. */
export function parseBuilderCapabilityConfiguration(value:unknown):BuilderCapabilityConfiguration {
  const hasAvailability=!!value&&typeof value==="object"&&Object.prototype.hasOwnProperty.call(value,"availability");
  const record=exact(value,hasAvailability?["schemaVersion","global","plans","availability"]:["schemaVersion","global","plans"]);
  let availability:BuilderFeatureAvailability|undefined;
  if(hasAvailability){
    const states=exact(record.availability,BUILDER_CAPABILITY_KEYS);
    if(BUILDER_CAPABILITY_KEYS.some(key=>states[key]!=="available"&&states[key]!=="planned"))return invalid();
    availability=Object.freeze(
      Object.fromEntries(
        BUILDER_CAPABILITY_KEYS.map(key=>[key,states[key]])
      )
    ) as BuilderFeatureAvailability;
  }
  if(record.schemaVersion!==1) return invalid();
  const plans=exact(record.plans,BUILDER_CAPABILITY_PLANS);
  const extended=!!record.global&&typeof record.global==="object"&&Object.prototype.hasOwnProperty.call(record.global,"remove_branding");
  const global=switches(record.global,extended);
  const parsed=Object.freeze(Object.fromEntries(BUILDER_CAPABILITY_PLANS.map(p=>[p,switches(plans[p],extended)])) as Record<BuilderCapabilityPlan,CapabilitySwitches>);
  if(extended&&parsed.free.remove_branding!==false)return invalid();
  return Object.freeze({schemaVersion:1,global,plans:parsed,...(availability?{availability}:{})});
}
/** A suggested draft for an operator to review and publish, never an active
 * policy fallback or an assertion that integrations are operational. */
export function withBuilderAvailabilityDraft(configuration:BuilderCapabilityConfiguration):BuilderCapabilityConfiguration {
  if(configuration.availability)return configuration;
  const planned=new Set<string>(["custom_domain","team","advanced_deploy"]);
  return parseBuilderCapabilityConfiguration({...configuration,availability:Object.fromEntries(BUILDER_CAPABILITY_KEYS.map(key=>[key,planned.has(key)?"planned":"available"]))});
}
/** Configuration is one prerequisite, never proof of eligibility, payment,
 * implementation readiness, project ownership, balance or metering. */
export function builderCapabilityConfigured(configuration:BuilderCapabilityConfiguration,plan:BuilderCapabilityPlan,feature:BuilderCapabilityKey):boolean {
  // All verified paid plans remove the public badge. Historical branding switches
  // remain readable for revision compatibility, but cannot brand a paid customer.
  if(feature==="remove_branding")return builderPlanRemovesBranding(plan);
  return configuration.global[feature]===true && configuration.plans[plan]?.[feature]===true && configuration.availability?.[feature]!=="planned";
}
export function resolveBuilderCapability(input:{configuration:BuilderCapabilityConfiguration;plan:BuilderCapabilityPlan;feature:BuilderCapabilityKey;eligible:boolean;operationReady:boolean}):boolean {
  return input.eligible===true && input.operationReady===true && builderCapabilityConfigured(input.configuration,input.plan,input.feature);
}
/** Shared revision store for server-owned policy families. Callers select a
 * fixed product key and a strict parser, never a browser-controlled table or key. */
export type BuilderPolicyProduct="mail_resources"|"builder_ai"|"builder_commercial"|"builder_credit_topup"|"builder_credit_review"|"builder_credit_sales"|"builder_live_catalog"|"builder_operational";
export type PolicyRevision<T>=Readonly<{id:string;configuration:T}>;
export type PolicyHistoryEntry<T>=PolicyRevision<T>&Readonly<{publishedBy:string;createdAt:string}>;
export async function readOptionalPolicyRevision<T>(client:Pick<PrismaClient,"$queryRaw">,product:BuilderPolicyProduct,parse:(value:unknown)=>T):Promise<PolicyRevision<T>|null> {
  const rows=await client.$queryRaw<Array<{id:string;configuration:unknown}>>`
    SELECT r.id,r.configuration FROM "PlatformCapabilityPolicyHead" h
    LEFT JOIN "PlatformCapabilityPolicyRevision" r ON r.product=h.product AND r.id=h."revisionId"
    WHERE h.product=${product}`;
  if(rows.length===0)return null;
  if(rows.length!==1 || !rows[0]?.id) throw Error("BUILDER_CAPABILITY_POLICY_UNAVAILABLE");
  return {id:rows[0].id,configuration:parse(rows[0].configuration)};
}
export async function readPolicyRevision<T>(client:Pick<PrismaClient,"$queryRaw">,product:BuilderPolicyProduct,parse:(value:unknown)=>T):Promise<PolicyRevision<T>> {
  const revision=await readOptionalPolicyRevision(client,product,parse);
  if(!revision)throw Error("BUILDER_CAPABILITY_POLICY_UNAVAILABLE");
  return revision;
}
export async function listPolicyHistory<T>(client:Pick<PrismaClient,"$queryRaw">,product:BuilderPolicyProduct,parse:(value:unknown)=>T):Promise<PolicyHistoryEntry<T>[]> {
  const rows=await client.$queryRaw<Array<{id:string;configuration:unknown;publishedBy:string;createdAt:Date}>>`
    SELECT id,configuration,"publishedBy","createdAt" FROM "PlatformCapabilityPolicyRevision"
    WHERE product=${product} ORDER BY "createdAt" DESC,id DESC LIMIT 20`;
  return rows.map(row=>({id:row.id,configuration:parse(row.configuration),publishedBy:row.publishedBy,createdAt:row.createdAt.toISOString()}));
}
/** Trusted server service only. Authorization belongs to the existing Admin
 * caller; the CAS and transaction preserve history and prevent lost updates. */
export async function publishPolicyRevision<T>(input:{client:PrismaClient;expectedRevisionId:string|null;actorId:string;configuration:unknown},product:BuilderPolicyProduct,parse:(value:unknown)=>T):Promise<PolicyRevision<T>> {
  return input.client.$transaction(tx=>publishPolicyRevisionInTransaction({...input,client:tx},product,parse));
}
/** Reuse the same CAS within a caller's existing atomic publication. */
export async function publishPolicyRevisionInTransaction<T>(input:{client:Prisma.TransactionClient;expectedRevisionId:string|null;actorId:string;configuration:unknown},product:BuilderPolicyProduct,parse:(value:unknown)=>T):Promise<PolicyRevision<T>> {
  const configuration=parse(input.configuration);
  if((input.expectedRevisionId!==null&&(!input.expectedRevisionId.trim()||input.expectedRevisionId.length>64)) || !input.actorId.trim() || input.actorId.length>160) throw Error("BUILDER_CAPABILITY_PUBLICATION_INVALID");
  const id=randomUUID();
  const tx=input.client;
    await tx.$executeRaw`INSERT INTO "PlatformCapabilityPolicyRevision" (id,product,configuration,"publishedBy") VALUES (${id},${product},${JSON.stringify(configuration)}::jsonb,${input.actorId})`;
    const updated=input.expectedRevisionId===null
      ? await tx.$executeRaw`INSERT INTO "PlatformCapabilityPolicyHead" (product,"revisionId") VALUES (${product},${id}) ON CONFLICT (product) DO NOTHING`
      : await tx.$executeRaw`UPDATE "PlatformCapabilityPolicyHead" SET "revisionId"=${id} WHERE product=${product} AND "revisionId"=${input.expectedRevisionId}`;
    if(updated!==1) throw Error("BUILDER_CAPABILITY_REVISION_CONFLICT");
    return {id,configuration};
}
/** Single coherent active revision read; no mutable process cache. */
export function readBuilderCapabilityRevision(client:Pick<PrismaClient,"$queryRaw">):Promise<BuilderCapabilityRevision> {
  return readPolicyRevision(client,product,parseBuilderCapabilityConfiguration);
}
export type BuilderCapabilityHistoryEntry = PolicyHistoryEntry<BuilderCapabilityConfiguration>;
export function listBuilderCapabilityHistory(client:Pick<PrismaClient,"$queryRaw">):Promise<BuilderCapabilityHistoryEntry[]> {
  return listPolicyHistory(client,product,parseBuilderCapabilityConfiguration);
}
export function publishBuilderCapabilityRevision(input:{client:PrismaClient;expectedRevisionId:string;actorId:string;configuration:unknown}):Promise<BuilderCapabilityRevision> {
  return publishPolicyRevision(input,product,parseBuilderCapabilityConfiguration);
}
