import {prisma} from "@zoeskoul/platform-server/prisma";
import {checkV1Feature} from "../../../zoebuild/src/lib/billing/v1FeatureAccess";
import {cloudflareCustomHostnameConfig,createCloudflareCustomHostnameProvider} from "./cloudflareCustomHostnameProvider";
import {connectHostedCustomDomain,configureHostedCustomDomains,configureHostedDomainRedirect,HostedCustomDomainError,readHostedCustomDomains,removeHostedCustomDomain} from "./hostedCustomDomain";
import type {HostingScope} from "@zoeskoul/hosting-core/identity";
const reply=(body:Record<string,unknown>,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"no-store, max-age=0"}});
function failure(error:unknown){
 if(error instanceof HostedCustomDomainError){
  const status=error.code==="CUSTOM_DOMAIN_NOT_FOUND"?404:error.code==="CUSTOM_DOMAIN_INVALID"||error.code==="CUSTOM_DOMAIN_RESERVED"?400:error.code==="CUSTOM_DOMAIN_CONFLICT"||error.code==="CUSTOM_DOMAIN_PROJECT_NOT_PUBLISHED"?409:503;
  return reply({ok:false,code:error.code},status);
 }
 return reply({ok:false,code:"CUSTOM_DOMAIN_UNAVAILABLE"},503);
}
export async function domainSettings(owned:HostingScope,signal?:AbortSignal){
 const denial=await checkV1Feature(owned.ownerId,"custom_domain");
 try{
  let provider,providerAvailable=true;
  try{const config=cloudflareCustomHostnameConfig(process.env);provider=createCloudflareCustomHostnameProvider(config,fetch,signal);}catch{providerAvailable=false;}
  let settings;
  try{settings=await readHostedCustomDomains(prisma,owned,provider);}catch{providerAvailable=false;settings=await readHostedCustomDomains(prisma,owned);}
  return reply({ok:true,...settings,domain:settings.domains[0]??null,providerAvailable,connectAllowed:!denial,denialCode:denial?.code??null});
 }catch(error){return failure(error);}
}
export async function domainCommand(owned:HostingScope,body:unknown,signal?:AbortSignal){
 if(!body||typeof body!=="object"||Array.isArray(body))return reply({ok:false,code:"CUSTOM_DOMAIN_INVALID"},400);
 const input=body as Record<string,unknown>,action=input.action;
 if(typeof action!=="string"||!["connect","remove","reconcile","configure","redirect"].includes(action)||Object.keys(input).some(key=>!["action","hostname","redirectEnabled","destination"].includes(key))||action==="reconcile"&&"hostname" in input||action!=="configure"&&"redirectEnabled" in input||action!=="redirect"&&"destination" in input)return reply({ok:false,code:"CUSTOM_DOMAIN_INVALID"},400);
 if((action==="connect"||action==="configure"||action==="redirect"||"hostname" in input)&&typeof input.hostname!=="string"||action==="configure"&&typeof input.redirectEnabled!=="boolean"||action==="redirect"&&input.destination!==null&&typeof input.destination!=="string")return reply({ok:false,code:"CUSTOM_DOMAIN_INVALID"},400);
 try{
  if(action==="reconcile"){
   const config=cloudflareCustomHostnameConfig(process.env),provider=createCloudflareCustomHostnameProvider(config,fetch,signal);
   const settings=await readHostedCustomDomains(prisma,owned,provider);
   return reply({ok:true,...settings,domain:settings.domains[0]??null});
  }
  if(action!=="remove"){
   const denial=await checkV1Feature(owned.ownerId,"custom_domain");if(denial)return reply({ok:false,code:denial.code},denial.status);
  }
  if(action==="redirect"){
   await configureHostedDomainRedirect(prisma,owned,input.hostname as string,input.destination as string|null);
   return reply({ok:true,...await readHostedCustomDomains(prisma,owned)});
  }
  if(action==="configure"){
   cloudflareCustomHostnameConfig(process.env);
   await configureHostedCustomDomains(prisma,owned,input.hostname as string,input.redirectEnabled as boolean);
   return reply({ok:true,...await readHostedCustomDomains(prisma,owned)});
  }
  const config=cloudflareCustomHostnameConfig(process.env,true),provider=createCloudflareCustomHostnameProvider(config,fetch,signal);
  if(action==="remove"){
   const result=await removeHostedCustomDomain(prisma,owned,provider,input.hostname as string|undefined);
   return reply({ok:true,result,...await readHostedCustomDomains(prisma,owned)});
  }
  const domain=await connectHostedCustomDomain(prisma,owned,input.hostname as string,config.cnameTarget,provider);
  return reply({ok:true,domain,...await readHostedCustomDomains(prisma,owned)});
 }catch(error){return failure(error);}
}
