import "server-only";
import {randomBytes,randomUUID} from "node:crypto";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {createBuildSecretStore} from "@zoeskoul/platform-server/security/buildSecretStore";
import type {PrismaClient} from "@zoeskoul/db";
import {nativePreviewProjectLabel} from "./reactPreviewApplicationOrigin";
import {FLY_PREVIEW_PROVIDER} from "./reactPreviewFlyOriginProof";
import {advanceFlyProvision,createFlyProvisionApi,validateFlyProvisionConfig,validFlyToken,type FlyProvisionConfig} from "./reactPreviewFlyProvisionCore";

const unavailable=()=>Error("FLY_ORIGIN_PROVISIONING_UNAVAILABLE");
const where={type:"preview_origin" as const,provider:FLY_PREVIEW_PROVIDER};
function configFor(projectId:string,env=process.env){
 const capacity=Number(env.ZOEBUILD_FLY_MAX_GATEWAYS);
 if(env.ZOEBUILD_PREVIEW_ORIGIN_PROVIDER!=="fly"||!Number.isSafeInteger(capacity)||capacity<1)throw unavailable();
 const config=validateFlyProvisionConfig({schemaVersion:1,hostname:nativePreviewProjectLabel(projectId)+".fly.dev",organizationId:Number(env.ZOEBUILD_FLY_ORGANIZATION_ID),organizationSlug:env.ZOEBUILD_FLY_ORGANIZATION,image:env.ZOEBUILD_FLY_GATEWAY_IMAGE,region:env.ZOEBUILD_FLY_REGION,receiverOrigin:env.ZOEBUILD_FLY_RECEIVER_ORIGIN,operationId:randomUUID(),phase:"app"},projectId);
 return {config,capacity};
}
/** Called only after authenticated project ownership and current source validation.
 * Reserve the resource and vault credential atomically, before any provider call.
 * Global capacity reflects provisioned provider capacity, not customer tier. */
export async function requestOwnedFlyOrigin(projectId:string,ownerId:string):Promise<"ready"|"pending">{
 const {config,capacity}=configFor(projectId);
 return prisma.$transaction(async tx=>{
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended('zoebuild-fly-preview-capacity-v1',0))`;
  const project=await tx.buildProject.findFirst({where:{id:projectId,codeProject:{ownerId}},select:{id:true}});
  if(!project)throw unavailable();
  const rows=await tx.buildResource.findMany({where:{...where,buildProjectId:projectId},take:2});
  if(rows.length>1)throw unavailable();
  const row=rows[0];
  if(row){
   const old=validateFlyProvisionConfig(row.config,projectId);
   if(old.organizationId!==config.organizationId||old.organizationSlug!==config.organizationSlug||old.receiverOrigin!==config.receiverOrigin||old.image!==config.image||old.region!==config.region)throw unavailable();
   if(row.status==="ready")return "ready";
   if(row.status==="provisioning")return "pending";
   throw unavailable();
  }
  if(await tx.buildResource.count({where:{...where,status:{not:"deleted"}}})>=capacity)throw unavailable();
  const {secretRef}=await createBuildSecretStore({prisma:tx}).put({buildProjectId:projectId,value:{transportSecret:randomBytes(32).toString("hex")}});
  await tx.buildResource.create({data:{...where,buildProjectId:projectId,secretRef,status:"provisioning",region:config.region,config}});
  return "pending";
 },{timeout:10000,isolationLevel:"Serializable"});
}
/** Only the independently managed worker has a mutation token. Each claim is a
 * durable CAS lease. Ambiguous IP/Machine operations are observation-only. */
export function startFlyPreviewOriginSupervisor(client:PrismaClient){
 const token=process.env.ZOEBUILD_FLY_WRITE_TOKEN??"";
 const readToken=token; // worker already has the write credential; editor has a separate read-only token
 if(!validFlyToken(token))throw unavailable();
 configFor("validation");
 const api=createFlyProvisionApi(token);const vault=createBuildSecretStore({prisma:client});
 let stopping=false,timer:ReturnType<typeof setTimeout>|undefined,inFlight:Promise<void>|undefined;
 async function scan(){
  const rows=await client.buildResource.findMany({where:{...where,status:"provisioning"},orderBy:{updatedAt:"asc"}});
  for(const row of rows){
   if(stopping)return;
   let cfg:FlyProvisionConfig;
   try{cfg=validateFlyProvisionConfig(row.config,row.buildProjectId);}catch{continue;}
   const now=Date.now();if((cfg.nextAt??0)>now||(cfg.leaseUntil??0)>now)continue;
   const desired=configFor(row.buildProjectId).config;
   if(cfg.organizationId!==desired.organizationId||cfg.organizationSlug!==desired.organizationSlug||cfg.image!==desired.image||cfg.region!==desired.region||cfg.receiverOrigin!==desired.receiverOrigin)continue;
   const prior=cfg;const lease=randomUUID();cfg={...cfg,lease,leaseUntil:now+120000};
   const claimed=await client.buildResource.updateMany({where:{id:row.id,status:"provisioning",updatedAt:row.updatedAt,config:{equals:prior}},data:{config:cfg}});
   if(claimed.count!==1)continue;
   // Match the lease and non-revoked status on every checkpoint.
   const owned={id:row.id,status:"provisioning" as const,config:{path:["lease"],equals:lease}};
   let ready=false,failed=false;
   try{
    if(!row.secretRef)throw unavailable();
    const value=await vault.read({buildProjectId:row.buildProjectId,secretRef:row.secretRef});
    if(!value||typeof value!=="object"||Array.isArray(value)||!("transportSecret" in value)||typeof value.transportSecret!=="string")throw unavailable();
    await advanceFlyProvision({...row,config:cfg},{api,readToken,secret:value.transportSecret,checkpoint:async patch=>{
     const result=await client.buildResource.updateMany({where:owned,data:patch});
     if(result.count!==1)throw unavailable();cfg=patch.config;ready=patch.status==="ready";
    }});
   }catch{failed=true;console.warn("FLY_ORIGIN_PROVISIONING_STEP_UNAVAILABLE");}
   finally{if(!ready){const delay=failed?15000:cfg.phase.endsWith("pending")?5000:1000;await client.buildResource.updateMany({where:owned,data:{config:{...cfg,leaseUntil:0,nextAt:Date.now()+delay}}});}}
   // Bound provider load; no browser request owns or interrupts this work.
   return;
  }
 }
 const tick=()=>{if(stopping)return;inFlight=scan().catch(()=>{console.warn("FLY_ORIGIN_PROVISIONING_SCAN_UNAVAILABLE");}).finally(()=>{inFlight=undefined;if(!stopping)timer=setTimeout(tick,1000);});};
 tick();return {async stop(){stopping=true;if(timer)clearTimeout(timer);await inFlight;}};
}
