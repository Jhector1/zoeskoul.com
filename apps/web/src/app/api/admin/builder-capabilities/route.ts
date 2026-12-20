import { requireAdmin } from "@/lib/admin/requireAdmin";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import {builderPolicyPublicationConfigured,verifyBuilderPolicyPublicationDatabase} from "@/lib/billing/builderPlatformDatabaseIdentity";
import {readLimitedHandoffJson} from "@/lib/auth/buildHandoffBody";
import { appCorsJson, appCorsPreflight, applyAppCorsHeaders, isAppOriginAllowed } from "@/lib/http/appCors";
import { BUILDER_CAPABILITY_KEYS, BUILDER_BRANDING_CAPABILITY_KEYS, hasBuilderBrandingPolicy, withBuilderBrandingDefaults, withBuilderAvailabilityDraft, BUILDER_CAPABILITY_PLANS, listBuilderCapabilityHistory, parseBuilderCapabilityConfiguration, publishBuilderCapabilityRevision, readBuilderCapabilityRevision } from "@zoeskoul/platform-server/billing/platformCapabilityPolicy";

import {BUILDER_PLAN_FEATURE_ROWS} from "@zoeskoul/platform-server/billing/platformCapabilityVocabulary";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// One-time schema compatibility guard, not a commercial feature switch.
// Never write the expanded revision until all production policy readers are upgraded.
function availabilityWritesConfigured(){
  return process.env.NODE_ENV!=="production"||process.env.ZOEBUILD_CAPABILITY_AVAILABILITY_WRITE_ENABLED==="1";
}
function response(req:Request,body:Record<string,unknown>,status=200) {
  const result=appCorsJson(req,body,{status});
  result.headers.set("Cache-Control","private, no-store");
  return result;
}
async function deny(req:Request) {
  if(!isAppOriginAllowed(req))return response(req,{error:"Forbidden."},403);
  const denied=await requireAdmin(req);
  if(!denied)return null;
  const result=applyAppCorsHeaders(req,denied);
  result.headers.set("Cache-Control","private, no-store");
  return result;
}
export function OPTIONS(req:Request){return appCorsPreflight(req);}
export async function GET(req:Request) {
  const denied=await deny(req);if(denied)return denied;
  try {
    const active=await readBuilderCapabilityRevision(prisma);
    const history=await listBuilderCapabilityHistory(prisma);
    const brandingWrites=process.env.ZOEBUILD_BRANDING_POLICY_WRITE_ENABLED==="1";
    const extended=hasBuilderBrandingPolicy(active.configuration);
    const showBranding=brandingWrites||extended;
    const project=<T extends typeof active>(revision:T):T=>({...revision,configuration:showBranding?withBuilderBrandingDefaults(revision.configuration):revision.configuration});
    const featureRows=[
      ...BUILDER_PLAN_FEATURE_ROWS.map(row=>({...row,availabilityControlled:true})),
      ...(showBranding?[{key:"remove_branding",label:"Remove ZoeBuild branding",availabilityControlled:false}]:[]),
    ];
    const publicationAllowed=(!extended||brandingWrites)&&await verifyBuilderPolicyPublicationDatabase(prisma);
    return response(req,{active:project(active),availabilityDraft:withBuilderAvailabilityDraft(project(active).configuration),featureRows,history:history.map(project),features:showBranding?BUILDER_BRANDING_CAPABILITY_KEYS:BUILDER_CAPABILITY_KEYS,plans:BUILDER_CAPABILITY_PLANS,publicationAllowed,availabilityPublicationAllowed:publicationAllowed&&availabilityWritesConfigured()});
  }catch{return response(req,{error:"Capability configuration unavailable."},503);}
}
export async function POST(req:Request) {
  // Mutations require an explicit allowed browser origin and JSON, in addition to Admin auth.
  if(!req.headers.get("Origin"))return response(req,{error:"Forbidden."},403);
  const denied=await deny(req);if(denied)return denied;
  if(req.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase()!=="application/json")return response(req,{error:"JSON required."},415);
  if(!builderPolicyPublicationConfigured())return response(req,{error:"Verified platform database configuration required."},403);
  const session=await auth();
  const actorId=(session?.user as {id?:unknown}|undefined)?.id;
  if(typeof actorId!=="string"||!actorId.trim()||actorId.length>160)return response(req,{error:"Authenticated operator required."},403);
  let configuration:ReturnType<typeof parseBuilderCapabilityConfiguration>;
  let expectedRevisionId:string;
  try {
    const body:unknown=await readLimitedHandoffJson(req,16384);
    if(!body||typeof body!=="object"||Array.isArray(body)||Object.keys(body).length!==2||!("configuration" in body)||!("expectedRevisionId" in body))throw Error("Invalid body");
    if(typeof body.expectedRevisionId!=="string"||!body.expectedRevisionId.trim()||body.expectedRevisionId.length>64)throw Error("Invalid revision");
    expectedRevisionId=body.expectedRevisionId;
    configuration=parseBuilderCapabilityConfiguration(body.configuration);
  }catch{return response(req,{error:"Invalid capability configuration."},400);}
  try {
    if(!await verifyBuilderPolicyPublicationDatabase(prisma))return response(req,{error:"Platform database identity could not be verified."},403);
    const brandingWrites=process.env.ZOEBUILD_BRANDING_POLICY_WRITE_ENABLED==="1";
    const current=await readBuilderCapabilityRevision(prisma);
    if(current.id!==expectedRevisionId)return response(req,{error:"Configuration changed. Reload before publishing.",code:"REVISION_CONFLICT"},409);
    if(!brandingWrites&&(hasBuilderBrandingPolicy(current.configuration)||hasBuilderBrandingPolicy(configuration)))return response(req,{error:"Branding policy rollout is not yet authorized."},403);
    if(brandingWrites&&!hasBuilderBrandingPolicy(configuration))return response(req,{error:"Reload the complete capability policy before publishing."},409);
    // An older Admin client changing a plan toggle must not erase a published
    // availability map. New clients can explicitly publish the complete map.
    if(current.configuration.availability&&!configuration.availability)configuration=parseBuilderCapabilityConfiguration({...configuration,availability:current.configuration.availability});
    if(!availabilityWritesConfigured()&&BUILDER_CAPABILITY_KEYS.some(key=>configuration.availability?.[key]!==current.configuration.availability?.[key]))return response(req,{error:"Availability policy rollout is not yet authorized."},403);
    const active=await publishBuilderCapabilityRevision({client:prisma,actorId,expectedRevisionId,configuration});
    return response(req,{active});
  }catch(error){
    if(error instanceof Error&&error.message==="BUILDER_CAPABILITY_REVISION_CONFLICT")return response(req,{error:"Configuration changed. Reload before publishing.",code:"REVISION_CONFLICT"},409);
    return response(req,{error:"Capability publication unavailable."},503);
  }
}
