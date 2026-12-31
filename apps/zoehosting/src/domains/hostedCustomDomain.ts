import "server-only";

import {randomUUID} from "node:crypto";
import {Prisma,type BuildCustomDomain,type PrismaClient} from "@zoeskoul/db";
import {productionHostedConfig} from "../authority/hostedProductionPolicy";
import {effectiveDomainRedirects,platformPublicHostname,projectDomainRedirects,publicDomainRedirects,setDomainRedirect,type DomainRedirect} from "@zoeskoul/hosting-core/hostedDomainRedirectPolicy";
import {HOSTED_CUSTOM_DOMAIN_LIMIT,hostedCustomDomainAdmissionLimit,hostedCustomHostnameSetAllowed,effectivePrimaryCustomHostname,customDomainRedirectTarget} from "@zoeskoul/hosting-core/hostedCustomDomainPair";
import {customHostnameValidationMethod,type CloudflareCustomHostname,type CustomHostnameValidationMethod,type CustomHostnameValidationRecord} from "./cloudflareCustomHostnameProvider";

import {validateCustomerHostname} from "@zoeskoul/hosting-core/customerHostnamePolicy";
const ID=/^[A-Za-z0-9_-]{4,128}$/;
const PROVIDER_ID=/^[a-f0-9]{32}$/;
const STATUS=/^[a-z][a-z0-9_]{1,31}$/;
type Provider=Readonly<{find(hostname:string):Promise<CloudflareCustomHostname|null>;read(id:string,hostname:string):Promise<CloudflareCustomHostname>;create(hostname:string):Promise<CloudflareCustomHostname>;remove(id:string):Promise<void>}>;
export type HostedCustomDomainView=Readonly<{
 hostname:string;state:"pending"|"ready"|"error";providerStatus:string;sslStatus:string;errorCode:string|null;
 validationMethod:CustomHostnameValidationMethod|null;
 dns:Readonly<{cname:CustomHostnameValidationRecord;ownership:CustomHostnameValidationRecord|null;certificateValidation:readonly CustomHostnameValidationRecord[]}>;
 updatedAt:string;removalPending:boolean;
}>;

export class HostedCustomDomainError extends Error{
 constructor(readonly code:"CUSTOM_DOMAIN_INVALID"|"CUSTOM_DOMAIN_RESERVED"|"CUSTOM_DOMAIN_CONFLICT"|"CUSTOM_DOMAIN_PROJECT_NOT_PUBLISHED"|"CUSTOM_DOMAIN_NOT_FOUND"|"CUSTOM_DOMAIN_PROVIDER_UNAVAILABLE"){super(code);this.name="HostedCustomDomainError";}
}
export function normalizeCustomerHostname(input:string){
 const result=validateCustomerHostname(input);
 if(!result.ok)throw new HostedCustomDomainError(result.code);
 return result.hostname;
}
function validation(value:unknown){
 if(value===null||!value||typeof value!=="object"||Array.isArray(value))return {validationMethod:null,ownership:null,certificateValidation:[] as CustomHostnameValidationRecord[]};
 const v=value as {validationMethod?:unknown;ownership?:unknown;certificateValidation?:unknown};
 const read=(raw:unknown):CustomHostnameValidationRecord|null=>{
  if(!raw||typeof raw!=="object"||Array.isArray(raw))return null;const r=raw as Record<string,unknown>;
  return (r.type==="TXT"||r.type==="CNAME")&&typeof r.name==="string"&&typeof r.value==="string"?{type:r.type,name:r.name,value:r.value}:null;
 };
 const ownership=read(v.ownership),records=Array.isArray(v.certificateValidation)?v.certificateValidation.map(read).filter((r):r is CustomHostnameValidationRecord=>r!==null).slice(0,8):[];
 return {validationMethod:customHostnameValidationMethod(v.validationMethod),ownership,certificateValidation:records};
}
export function hostedCustomDomainView(row:BuildCustomDomain):HostedCustomDomainView{
 if(!normalizeCustomerHostname(row.hostname)||!STATUS.test(row.providerStatus)||!STATUS.test(row.sslStatus))throw Error("CUSTOM_DOMAIN_STATE_INVALID");
 const {validationMethod,...records}=validation(row.validation),ready=row.removedAt===null&&row.operationKind!=="remove"&&row.providerStatus==="active"&&row.sslStatus==="active"&&row.operationStatus==="succeeded";
 const state=ready?"ready":row.operationStatus==="failed"?"error":"pending";
 return {hostname:row.hostname,state,providerStatus:row.providerStatus,sslStatus:row.sslStatus,errorCode:row.errorCode,validationMethod,dns:{cname:{type:"CNAME",name:row.hostname,value:row.cnameTarget},...records},updatedAt:row.updatedAt.toISOString(),removalPending:row.operationKind==="remove"};
}
function providerData(value:CloudflareCustomHostname){return {providerHostnameId:value.id,providerStatus:value.status,sslStatus:value.sslStatus,validation:{validationMethod:value.validationMethod??null,ownership:value.ownership,certificateValidation:value.certificateValidation},operationStatus:"succeeded",errorCode:null} as const;}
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
/** One provider read per tick. A conditional timestamp lease survives a
 * process exit. Explicit customer reconciliation remains available throughout. */
export async function reconcilePendingDomain(client:PrismaClient,provider:Provider,now=new Date()){
 const row=await client.buildCustomDomain.findFirst({
  where:{removedAt:null,operationKind:{not:"remove"},buildProjectId:{not:null},
   updatedAt:{lt:new Date(now.getTime()-300_000)},
   OR:[{operationStatus:"pending"},{operationStatus:"failed",errorCode:"CUSTOM_DOMAIN_PROVIDER_UNAVAILABLE"},
       {operationStatus:"succeeded",OR:[{providerStatus:{not:"active"}},{sslStatus:{not:"active"}}]}]},
  orderBy:[{updatedAt:"asc"},{hostname:"asc"}]
 });
 if(!row?.buildProjectId)return;
 const claimed=await client.buildCustomDomain.updateMany({where:{
  hostname:row.hostname,operationId:row.operationId,updatedAt:row.updatedAt,removedAt:null,
  ownerId:row.ownerId,buildProjectId:row.buildProjectId,operationKind:{not:"remove"},
  buildProject:{status:{not:"archived"},codeProject:{ownerId:row.ownerId,archivedAt:null}}
 },data:{updatedAt:now}});
 if(claimed.count===1)await reconcile(client,row,provider);
}

export async function readHostedCustomDomains(client:PrismaClient,scope:{ownerId:string;projectId:string},provider?:Provider){
 if(!ID.test(scope.ownerId)||!ID.test(scope.projectId))throw new HostedCustomDomainError("CUSTOM_DOMAIN_NOT_FOUND");
 const project=await client.buildProject.findFirst({where:{id:scope.projectId,status:{not:"archived"},codeProject:{ownerId:scope.ownerId,archivedAt:null}},select:{primaryCustomHostname:true,redirectCustomDomains:true,domainRedirects:true}});
 if(!project)throw new HostedCustomDomainError("CUSTOM_DOMAIN_NOT_FOUND");
 const rows=await client.buildCustomDomain.findMany({where:{buildProjectId:scope.projectId,ownerId:scope.ownerId,removedAt:null},orderBy:{hostname:"asc"}});
 if(!hostedCustomHostnameSetAllowed(rows.map(r=>r.hostname),Array.isArray(project.domainRedirects)))throw new HostedCustomDomainError("CUSTOM_DOMAIN_CONFLICT");
 const results=await Promise.allSettled(rows.map(async row=>hostedCustomDomainView(provider&&row.operationKind!=="remove"?await reconcile(client,row,provider):row)));
 const domains=results.map(result=>{if(result.status==="rejected")throw result.reason;return result.value;});
 const ready=domains.filter(d=>d.state==="ready").map(d=>d.hostname);
 const routing=process.env.ZOEBUILD_HOSTED_DOMAIN_REDIRECTS_ENABLED==="1"?await readDomainRedirects(client,scope,ready,project.primaryCustomHostname,project.redirectCustomDomains):null;
 const redirects=routing?.redirects??null;
 const primaryHostname=routing?routing.primary:effectivePrimaryCustomHostname(ready,project.primaryCustomHostname);
 return {domains,domainLimit:hostedCustomDomainAdmissionLimit(process.env),primaryHostname,preferredHostname:project.primaryCustomHostname,redirectEnabled:project.redirectCustomDomains,...(redirects===null?{}:{redirects})};
}
function redirectConfig(){
 const cfg=productionHostedConfig(process.env);
 if(!cfg||process.env.ZOEBUILD_HOSTED_DOMAIN_REDIRECTS_ENABLED!=="1"||process.env.ZOEBUILD_CUSTOM_DOMAINS_ENABLED!=="1")throw new HostedCustomDomainError("CUSTOM_DOMAIN_PROVIDER_UNAVAILABLE");
 return cfg;
}
function initialRedirects(raw:unknown,canonical:string,ready:readonly string[],domain:string,primary:string|null,enabled:boolean):DomainRedirect[]{
 if(raw!==null&&raw!==undefined)return projectDomainRedirects(raw,canonical,ready,domain);
 const target=customDomainRedirectTarget(ready,primary,enabled);
 return target?ready.filter(source=>source!==target).map<DomainRedirect>(source=>[source,target,"project"]):[];
}
async function readDomainRedirects(client:PrismaClient,scope:{ownerId:string;projectId:string},ready:readonly string[],primary:string|null,enabled:boolean){
 const cfg=redirectConfig();
 const project=await client.buildProject.findFirst({where:{id:scope.projectId,status:{not:"archived"},codeProject:{ownerId:scope.ownerId,archivedAt:null},hostedActivation:{deploymentId:{not:null}}},select:{domainRedirects:true,hostedHostname:{select:{hostname:true}}}});
 if(!project?.hostedHostname)return null;
 const canonical=project.hostedHostname.hostname;
 const rules=effectiveDomainRedirects(project.domainRedirects,canonical,ready,cfg.domain,primary,enabled);
 return {redirects:publicDomainRedirects(rules,canonical,cfg.domain),primary:rules.find(r=>r[0]===canonical)?.[1]??null};
}
export async function configureHostedDomainRedirect(client:PrismaClient,scope:{ownerId:string;projectId:string},source:string,destination:string|null){
 const cfg=redirectConfig();
 return client.$transaction(async tx=>{
  const project=await tx.buildProject.findFirst({where:{id:scope.projectId,status:{not:"archived"},stackId:"tanstack-start-v1",codeProject:{ownerId:scope.ownerId,archivedAt:null},hostedActivation:{deploymentId:{not:null}},hostedHostname:{isNot:null}},select:{id:true,domainRedirects:true,primaryCustomHostname:true,redirectCustomDomains:true,hostedHostname:{select:{hostname:true}}}});
  if(!project?.hostedHostname)throw new HostedCustomDomainError("CUSTOM_DOMAIN_PROJECT_NOT_PUBLISHED");
  const rows=await tx.buildCustomDomain.findMany({where:{buildProjectId:scope.projectId,ownerId:scope.ownerId,removedAt:null}});
  const ready=rows.filter(r=>hostedCustomDomainView(r).state==="ready").map(r=>r.hostname);
  const canonical=project.hostedHostname.hostname;
  const platform=source===platformPublicHostname(canonical,cfg.domain)||source===canonical;
  let rules:DomainRedirect[];
  try{rules=setDomainRedirect(initialRedirects(project.domainRedirects,canonical,ready,cfg.domain,project.primaryCustomHostname,project.redirectCustomDomains),canonical,ready,cfg.domain,source,destination);}
  catch{throw new HostedCustomDomainError("CUSTOM_DOMAIN_INVALID");}
  if(platform&&!rules.some(([from,to,kind])=>from===canonical&&kind==="project"&&(!project.primaryCustomHostname||project.primaryCustomHostname===to)))throw new HostedCustomDomainError("CUSTOM_DOMAIN_INVALID");
  if(rules.some(([from,to])=>from===project.primaryCustomHostname||to===canonical))throw new HostedCustomDomainError("CUSTOM_DOMAIN_CONFLICT");
  await tx.buildProject.update({where:{id:project.id},data:{domainRedirects:rules,redirectCustomDomains:false}});
 },{isolationLevel:"Serializable"});
}
export async function configureHostedCustomDomains(client:PrismaClient,scope:{ownerId:string;projectId:string},requested:string,redirectEnabled:boolean){
 if(process.env.ZOEBUILD_HOSTED_DOMAIN_REDIRECTS_ENABLED==="1"&&redirectEnabled)throw new HostedCustomDomainError("CUSTOM_DOMAIN_CONFLICT");
 const hostname=normalizeCustomerHostname(requested);
 return client.$transaction(async tx=>{
  const project=await tx.buildProject.findFirst({where:{id:scope.projectId,status:{not:"archived"},codeProject:{ownerId:scope.ownerId,archivedAt:null}},select:{id:true,domainRedirects:true,hostedHostname:{select:{hostname:true}}}});
  if(!project)throw new HostedCustomDomainError("CUSTOM_DOMAIN_NOT_FOUND");
  const rows=await tx.buildCustomDomain.findMany({where:{buildProjectId:scope.projectId,ownerId:scope.ownerId,removedAt:null}});
  if(!hostedCustomHostnameSetAllowed(rows.map(r=>r.hostname),Array.isArray(project.domainRedirects))||!rows.some(r=>r.hostname===hostname&&hostedCustomDomainView(r).state==="ready"))throw new HostedCustomDomainError("CUSTOM_DOMAIN_CONFLICT");
  const canonical=project.hostedHostname?.hostname;
  const rules=canonical&&Array.isArray(project.domainRedirects)&&process.env.ZOEBUILD_HOSTED_DOMAIN_REDIRECTS_ENABLED==="1"
    ?projectDomainRedirects(project.domainRedirects,canonical,rows.map(r=>r.hostname),redirectConfig().domain)
      .filter(([from,to])=>from!==canonical&&from!==hostname&&to!==canonical):undefined;
  await tx.buildProject.update({where:{id:project.id},data:{primaryCustomHostname:hostname,redirectCustomDomains:redirectEnabled,...(rules?{domainRedirects:rules}:{})}});
 },{isolationLevel:"Serializable"});
}
export async function connectHostedCustomDomain(client:PrismaClient,scope:{ownerId:string;projectId:string},requested:string,cnameTarget:string,provider:Provider){
 const hostname=normalizeCustomerHostname(requested);if(!ID.test(scope.ownerId)||!ID.test(scope.projectId))throw new HostedCustomDomainError("CUSTOM_DOMAIN_NOT_FOUND");
 const operationId=randomUUID();
 const row=await client.$transaction(async tx=>{
  const project=await tx.buildProject.findFirst({where:{id:scope.projectId,status:{not:"archived"},stackId:"tanstack-start-v1",codeProject:{ownerId:scope.ownerId,archivedAt:null},hostedActivation:{deploymentId:{not:null}},hostedHostname:{isNot:null}},select:{id:true,domainRedirects:true,primaryCustomHostname:true,redirectCustomDomains:true,hostedHostname:{select:{hostname:true}}}});
  if(!project)throw new HostedCustomDomainError("CUSTOM_DOMAIN_PROJECT_NOT_PUBLISHED");
  const [projectDomains,claimed]=await Promise.all([tx.buildCustomDomain.findMany({where:{buildProjectId:scope.projectId,removedAt:null}}),tx.buildCustomDomain.findUnique({where:{hostname}})]);
  const others=projectDomains.filter(d=>d.hostname!==hostname);
  const names=[...others.map(d=>d.hostname),hostname];
  const existing=projectDomains.some(d=>d.hostname===hostname);
  const extended=hostedCustomDomainAdmissionLimit(process.env)>HOSTED_CUSTOM_DOMAIN_LIMIT;
  // Permit exact retries of existing independent records if new admission is
  // paused. Never relax owner scope or an unsettled removal.
  if(!hostedCustomHostnameSetAllowed(names,extended||existing&&Array.isArray(project.domainRedirects))||others.some(d=>d.ownerId!==scope.ownerId||d.operationKind==="remove"))throw new HostedCustomDomainError("CUSTOM_DOMAIN_CONFLICT");
  if(claimed&&claimed.operationKind==="remove"&&claimed.removedAt===null)throw new HostedCustomDomainError("CUSTOM_DOMAIN_CONFLICT");
  if(claimed&&claimed.ownerId!==scope.ownerId)throw new HostedCustomDomainError("CUSTOM_DOMAIN_CONFLICT");
  if(claimed&&claimed.buildProjectId&&claimed.buildProjectId!==scope.projectId)throw new HostedCustomDomainError("CUSTOM_DOMAIN_CONFLICT");
  if(!hostedCustomHostnameSetAllowed(names,false)&&!Array.isArray(project.domainRedirects)){
   // Persist independent routing before adding a hostname that the legacy
   // protocol cannot represent. Preserve the old pair's exact redirect.
   if(!extended||!project.hostedHostname)throw new HostedCustomDomainError("CUSTOM_DOMAIN_CONFLICT");
   const cfg=redirectConfig(),ready=projectDomains.filter(r=>hostedCustomDomainView(r).state==="ready").map(r=>r.hostname);
   const rules=initialRedirects(project.domainRedirects,project.hostedHostname.hostname,ready,cfg.domain,project.primaryCustomHostname,project.redirectCustomDomains);
   await tx.buildProject.update({where:{id:project.id},data:{domainRedirects:rules,redirectCustomDomains:false}});
  }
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
export async function removeHostedCustomDomain(client:PrismaClient,scope:{ownerId:string;projectId:string},provider:Provider,requested?:string){
 const hostname=requested===undefined?undefined:normalizeCustomerHostname(requested);
 const operationId=randomUUID();
 const row=await client.$transaction(async tx=>{
  const rows=await tx.buildCustomDomain.findMany({where:{buildProjectId:scope.projectId,ownerId:scope.ownerId,removedAt:null,...(hostname?{hostname}:{})}});
  if(rows.length>1)throw new HostedCustomDomainError("CUSTOM_DOMAIN_CONFLICT");
  const current=rows[0];if(!current)throw new HostedCustomDomainError("CUSTOM_DOMAIN_NOT_FOUND");
  await tx.buildProject.updateMany({where:{id:scope.projectId,primaryCustomHostname:current.hostname,codeProject:{ownerId:scope.ownerId}},data:{primaryCustomHostname:null}});
  if(process.env.ZOEBUILD_HOSTED_DOMAIN_REDIRECTS_ENABLED==="1"){
   const project=await tx.buildProject.findFirst({where:{id:scope.projectId,codeProject:{ownerId:scope.ownerId}},select:{id:true,domainRedirects:true,hostedHostname:{select:{hostname:true}}}});
   if(project?.hostedHostname&&project.domainRedirects!==null){
    const cfg=redirectConfig();
    const all=await tx.buildCustomDomain.findMany({where:{buildProjectId:scope.projectId,ownerId:scope.ownerId,removedAt:null}});
    const remaining=all.filter(r=>r.hostname!==current.hostname&&hostedCustomDomainView(r).state==="ready").map(r=>r.hostname);
    const rules=projectDomainRedirects(project.domainRedirects,project.hostedHostname.hostname,remaining,cfg.domain);
    await tx.buildProject.update({where:{id:project.id},data:{domainRedirects:rules,redirectCustomDomains:false}});
   }
  }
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
