import "server-only";

import {randomUUID} from "node:crypto";
import {domainToASCII} from "node:url";
import {isIP} from "node:net";
import {Prisma,type BuildCustomDomain,type PrismaClient} from "@zoeskoul/db";
import type {CloudflareCustomHostname,CustomHostnameValidationRecord} from "./cloudflareCustomHostnameProvider";

const LABEL=/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const ID=/^[A-Za-z0-9_-]{4,128}$/;
const PROVIDER_ID=/^[a-f0-9]{32}$/;
const STATUS=/^[a-z][a-z0-9_]{1,31}$/;
const RESERVED_SUFFIXES=["zoebuild.site","zoeskoul.com","sites.zoebuild.test"];
const RESERVED_TLDS=new Set(["example","invalid","localhost","local","internal","test"]);
type Provider=Readonly<{find(hostname:string):Promise<CloudflareCustomHostname|null>;read(id:string,hostname:string):Promise<CloudflareCustomHostname>;create(hostname:string):Promise<CloudflareCustomHostname>;remove(id:string):Promise<void>}>;
export type HostedCustomDomainView=Readonly<{
 hostname:string;state:"pending"|"ready"|"error";providerStatus:string;sslStatus:string;errorCode:string|null;
 dns:Readonly<{cname:CustomHostnameValidationRecord;ownership:CustomHostnameValidationRecord|null;certificateValidation:readonly CustomHostnameValidationRecord[]}>;
 updatedAt:string;
}>;

export class HostedCustomDomainError extends Error{
 constructor(readonly code:"CUSTOM_DOMAIN_INVALID"|"CUSTOM_DOMAIN_RESERVED"|"CUSTOM_DOMAIN_CONFLICT"|"CUSTOM_DOMAIN_PROJECT_NOT_PUBLISHED"|"CUSTOM_DOMAIN_NOT_FOUND"|"CUSTOM_DOMAIN_PROVIDER_UNAVAILABLE"){super(code);this.name="HostedCustomDomainError";}
}
export function normalizeCustomerHostname(input:string){
 const value=input.trim().toLowerCase(),ascii=domainToASCII(value);
 if(!ascii||ascii!==value||ascii.length<4||ascii.length>253||ascii.endsWith(".")||isIP(ascii)!==0)throw new HostedCustomDomainError("CUSTOM_DOMAIN_INVALID");
 const labels=ascii.split(".");if(labels.length<2||labels.some(label=>!LABEL.test(label)))throw new HostedCustomDomainError("CUSTOM_DOMAIN_INVALID");
 if(RESERVED_SUFFIXES.some(suffix=>ascii===suffix||ascii.endsWith("."+suffix))||RESERVED_TLDS.has(labels.at(-1)!))throw new HostedCustomDomainError("CUSTOM_DOMAIN_RESERVED");
 return ascii;
}
function validation(value:unknown){
 if(value===null||!value||typeof value!=="object"||Array.isArray(value))return {ownership:null,certificateValidation:[] as CustomHostnameValidationRecord[]};
 const v=value as {ownership?:unknown;certificateValidation?:unknown};
 const read=(raw:unknown):CustomHostnameValidationRecord|null=>{
  if(!raw||typeof raw!=="object"||Array.isArray(raw))return null;const r=raw as Record<string,unknown>;
  return (r.type==="TXT"||r.type==="CNAME")&&typeof r.name==="string"&&typeof r.value==="string"?{type:r.type,name:r.name,value:r.value}:null;
 };
 const ownership=read(v.ownership),records=Array.isArray(v.certificateValidation)?v.certificateValidation.map(read).filter((r):r is CustomHostnameValidationRecord=>r!==null).slice(0,8):[];
 return {ownership,certificateValidation:records};
}
export function hostedCustomDomainView(row:BuildCustomDomain):HostedCustomDomainView{
 if(!normalizeCustomerHostname(row.hostname)||!STATUS.test(row.providerStatus)||!STATUS.test(row.sslStatus))throw Error("CUSTOM_DOMAIN_STATE_INVALID");
 const records=validation(row.validation),ready=row.removedAt===null&&row.operationKind!=="remove"&&row.providerStatus==="active"&&row.sslStatus==="active"&&row.operationStatus==="succeeded";
 const state=ready?"ready":row.operationStatus==="failed"?"error":"pending";
 return {hostname:row.hostname,state,providerStatus:row.providerStatus,sslStatus:row.sslStatus,errorCode:row.errorCode,dns:{cname:{type:"CNAME",name:row.hostname,value:row.cnameTarget},...records},updatedAt:row.updatedAt.toISOString()};
}
function providerData(value:CloudflareCustomHostname){return {providerHostnameId:value.id,providerStatus:value.status,sslStatus:value.sslStatus,validation:{ownership:value.ownership,certificateValidation:value.certificateValidation},operationStatus:"succeeded",errorCode:null} as const;}
async function markProviderMissing(client:PrismaClient,row:BuildCustomDomain){
 const updated=await client.buildCustomDomain.updateMany({where:{hostname:row.hostname,ownerId:row.ownerId,buildProjectId:row.buildProjectId,operationId:row.operationId,removedAt:null},data:{providerStatus:"missing",sslStatus:"missing",operationStatus:"failed",errorCode:"CUSTOM_DOMAIN_PROVIDER_NOT_FOUND"}});
 if(updated.count!==1)throw new HostedCustomDomainError("CUSTOM_DOMAIN_CONFLICT");
 return client.buildCustomDomain.findUniqueOrThrow({where:{hostname:row.hostname}});
}
async function findProviderHostname(row:BuildCustomDomain,provider:Provider){
 if(!row.providerHostnameId)return provider.find(row.hostname);
 try{return await provider.read(row.providerHostnameId,row.hostname);}catch(error){
  if(error instanceof Error&&error.message==="CUSTOM_DOMAIN_PROVIDER_NOT_FOUND")return provider.find(row.hostname);
  throw error;
 }
}
async function reconcile(client:PrismaClient,row:BuildCustomDomain,provider:Provider){
 try{
  const current=await findProviderHostname(row,provider);
  if(!current)return markProviderMissing(client,row);
  const updated=await client.buildCustomDomain.updateMany({where:{hostname:row.hostname,ownerId:row.ownerId,buildProjectId:row.buildProjectId,operationId:row.operationId,removedAt:null},data:providerData(current)});
  if(updated.count!==1)throw new HostedCustomDomainError("CUSTOM_DOMAIN_CONFLICT");
  return client.buildCustomDomain.findUniqueOrThrow({where:{hostname:row.hostname}});
 }catch(error){
  if(error instanceof HostedCustomDomainError)throw error;
  await client.buildCustomDomain.updateMany({where:{hostname:row.hostname,operationId:row.operationId,removedAt:null},data:{operationStatus:"failed",errorCode:"CUSTOM_DOMAIN_PROVIDER_UNAVAILABLE"}});
  throw new HostedCustomDomainError("CUSTOM_DOMAIN_PROVIDER_UNAVAILABLE");
 }
}
export async function readHostedCustomDomain(client:PrismaClient,scope:{ownerId:string;projectId:string},provider?:Provider){
 if(!ID.test(scope.ownerId)||!ID.test(scope.projectId))return null;
 let row=await client.buildCustomDomain.findFirst({where:{buildProjectId:scope.projectId,ownerId:scope.ownerId,removedAt:null}});
 if(!row)return null;
 // A read must never undo a pending or failed removal. Only a removal retry can settle it.
 if(provider&&row.operationKind!=="remove")row=await reconcile(client,row,provider);
 return hostedCustomDomainView(row);
}
export async function connectHostedCustomDomain(client:PrismaClient,scope:{ownerId:string;projectId:string},requested:string,cnameTarget:string,provider:Provider){
 const hostname=normalizeCustomerHostname(requested);if(!ID.test(scope.ownerId)||!ID.test(scope.projectId))throw new HostedCustomDomainError("CUSTOM_DOMAIN_NOT_FOUND");
 const operationId=randomUUID();
 const row=await client.$transaction(async tx=>{
  const project=await tx.buildProject.findFirst({where:{id:scope.projectId,status:{not:"archived"},stackId:"tanstack-start-v1",codeProject:{ownerId:scope.ownerId,archivedAt:null},hostedActivation:{deploymentId:{not:null}},hostedHostname:{isNot:null}},select:{id:true}});
  if(!project)throw new HostedCustomDomainError("CUSTOM_DOMAIN_PROJECT_NOT_PUBLISHED");
  const [projectDomain,claimed]=await Promise.all([tx.buildCustomDomain.findUnique({where:{buildProjectId:scope.projectId}}),tx.buildCustomDomain.findUnique({where:{hostname}})]);
  if(projectDomain&&projectDomain.hostname!==hostname)throw new HostedCustomDomainError("CUSTOM_DOMAIN_CONFLICT");
  if(claimed&&claimed.operationKind==="remove"&&claimed.removedAt===null)throw new HostedCustomDomainError("CUSTOM_DOMAIN_CONFLICT");
  if(claimed&&claimed.ownerId!==scope.ownerId)throw new HostedCustomDomainError("CUSTOM_DOMAIN_CONFLICT");
  if(claimed&&claimed.buildProjectId&&claimed.buildProjectId!==scope.projectId)throw new HostedCustomDomainError("CUSTOM_DOMAIN_CONFLICT");
  if(claimed)return tx.buildCustomDomain.update({where:{hostname},data:{buildProjectId:scope.projectId,cnameTarget,removedAt:null,operationId,operationKind:claimed.providerHostnameId?"reconcile":"create",operationStatus:"pending",errorCode:null}});
  return tx.buildCustomDomain.create({data:{hostname,ownerId:scope.ownerId,buildProjectId:scope.projectId,cnameTarget,providerStatus:"pending",sslStatus:"pending_validation",operationId,operationKind:"create",operationStatus:"pending"}});
 },{isolationLevel:"Serializable"});
 try{
  let current=await findProviderHostname(row,provider);
  if(!current)current=await provider.create(hostname);
  const updated=await client.buildCustomDomain.updateMany({where:{hostname,ownerId:scope.ownerId,buildProjectId:scope.projectId,operationId,removedAt:null},data:providerData(current)});
  if(updated.count!==1)throw new HostedCustomDomainError("CUSTOM_DOMAIN_CONFLICT");
  return hostedCustomDomainView(await client.buildCustomDomain.findUniqueOrThrow({where:{hostname}}));
 }catch(error){
  if(error instanceof HostedCustomDomainError)throw error;
  await client.buildCustomDomain.updateMany({where:{hostname,operationId,removedAt:null},data:{operationStatus:"failed",errorCode:"CUSTOM_DOMAIN_PROVIDER_UNAVAILABLE"}});
  throw new HostedCustomDomainError("CUSTOM_DOMAIN_PROVIDER_UNAVAILABLE");
 }
}
export async function removeHostedCustomDomain(client:PrismaClient,scope:{ownerId:string;projectId:string},provider:Provider){
 const operationId=randomUUID();
 const row=await client.$transaction(async tx=>{
  const current=await tx.buildCustomDomain.findFirst({where:{buildProjectId:scope.projectId,ownerId:scope.ownerId,removedAt:null}});
  if(!current)throw new HostedCustomDomainError("CUSTOM_DOMAIN_NOT_FOUND");
  return tx.buildCustomDomain.update({where:{hostname:current.hostname},data:{operationId,operationKind:"remove",operationStatus:"pending",errorCode:null}});
 },{isolationLevel:"Serializable"});
 try{
  // Verify exact hostname at the provider before deleting. Never delete an unrelated
  // resource based solely on a stored provider ID.
  const remote=await findProviderHostname(row,provider);
  if(remote&&row.providerHostnameId&&remote.id!==row.providerHostnameId)
   throw new Error("CUSTOM_DOMAIN_PROVIDER_ID_CHANGED");
  if(remote)await provider.remove(remote.id);
  const updated=await client.buildCustomDomain.updateMany({where:{hostname:row.hostname,ownerId:scope.ownerId,buildProjectId:scope.projectId,operationId},data:{buildProjectId:null,providerHostnameId:null,providerStatus:"deleted",sslStatus:"deleted",validation:Prisma.JsonNull,operationStatus:"succeeded",errorCode:null,removedAt:new Date()}});
  if(updated.count!==1)throw new HostedCustomDomainError("CUSTOM_DOMAIN_CONFLICT");
  return {hostname:row.hostname,removed:true as const};
 }catch(error){
  if(error instanceof HostedCustomDomainError)throw error;
  await client.buildCustomDomain.updateMany({where:{hostname:row.hostname,operationId,removedAt:null},data:{operationStatus:"failed",errorCode:"CUSTOM_DOMAIN_PROVIDER_UNAVAILABLE"}});
  throw new HostedCustomDomainError("CUSTOM_DOMAIN_PROVIDER_UNAVAILABLE");
 }
}
