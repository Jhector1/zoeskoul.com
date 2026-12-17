import "server-only";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {createBuildSecretStore} from "@zoeskoul/platform-server/security/buildSecretStore";
import {nativePreviewProjectIdFromLabel,nativePreviewProjectLabel} from "./reactPreviewApplicationOrigin";
import {timingSafeEqual} from "node:crypto";
import {FLY_PREVIEW_PROVIDER,verifyFlyPreviewOrigin,flyPreviewReadyProof} from "./reactPreviewFlyOriginProof";

/** Server-owned resource and vault lookup. No caller-supplied binding or credentials. */
async function readBinding(projectId:string,host:string,allowProvisioning=false){
 if(host!==`${nativePreviewProjectLabel(projectId)}.fly.dev`)throw new Error("FLY_PREVIEW_ORIGIN_NOT_READY");
 const rows=await prisma.buildResource.findMany({where:{buildProjectId:projectId,type:"preview_origin",provider:FLY_PREVIEW_PROVIDER},select:{providerRef:true,secretRef:true,status:true,config:true},take:2});
 const row=rows[0];const config=row?.config;
 if(rows.length!==1||!row||(row.status!=="ready"&&!(allowProvisioning&&row.status==="provisioning"))||!row.providerRef||!row.secretRef||!config||typeof config!=="object"||Array.isArray(config)||config.hostname!==host||config.schemaVersion!==1||typeof config.appNumericId!=="number"||!Number.isSafeInteger(config.appNumericId)||config.appNumericId<=0)throw new Error("FLY_PREVIEW_ORIGIN_NOT_READY");
 const org=process.env.ZOEBUILD_FLY_ORGANIZATION_ID??"";
 if(!/^[1-9][0-9]{0,15}$/.test(org)||!Number.isSafeInteger(Number(org))||config.organizationId!==Number(org))throw new Error("FLY_PREVIEW_ORIGIN_NOT_READY");
 const value=await createBuildSecretStore({prisma}).read({buildProjectId:projectId,secretRef:row.secretRef});
 if(!value||typeof value!=="object"||Array.isArray(value)||!("transportSecret" in value)||typeof value.transportSecret!=="string"||!/^([a-f0-9]{64})$/.test(value.transportSecret))throw new Error("FLY_PREVIEW_ORIGIN_NOT_READY");
 return {appId:row.providerRef,appNumericId:config.appNumericId,organizationId:Number(org),secret:value.transportSecret};
}

export async function assertOwnedFlyPreviewOriginReady(projectId:string,host:string):Promise<void>{
 const binding=await readBinding(projectId,host);
 await verifyFlyPreviewOrigin({projectId,host,...binding,token:process.env.ZOEBUILD_FLY_READ_TOKEN??""});
}

/** Private receiver only: no vault value is returned. Revoked bindings are
 * checked on every request, including requests using an older browser grant. */
export async function authorizeFlyReceiverTransport(input:unknown):Promise<true|string|null>{
 if(process.env.ZOEBUILD_PREVIEW_ORIGIN_PROVIDER!=="fly")return null;
 if(!input||typeof input!=="object"||Array.isArray(input))return null;
 const v=input as Record<string,unknown>;
 if(Object.keys(v).sort().join(",")!=="host,nonce,transportSecret"||typeof v.host!=="string"||!v.host.endsWith(".fly.dev")||typeof v.transportSecret!=="string"||!/^[a-f0-9]{64}$/.test(v.transportSecret)||!(v.nonce===null||typeof v.nonce==="string"&&/^[a-f0-9]{64}$/.test(v.nonce)))return null;
 const projectId=nativePreviewProjectIdFromLabel(v.host.slice(0,-8));
 if(!projectId)return null;
 const binding=await readBinding(projectId,v.host,v.nonce!==null).catch(()=>null);
 if(!binding||!timingSafeEqual(Buffer.from(binding.secret,"hex"),Buffer.from(v.transportSecret,"hex")))return null;
 return v.nonce===null?true:flyPreviewReadyProof(v.host,v.nonce,binding.secret);
}
