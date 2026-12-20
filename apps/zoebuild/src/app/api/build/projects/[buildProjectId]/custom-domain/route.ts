import {preferredCustomDomainUrl} from "@/lib/build/customDomainPublicLink";
import {NextResponse} from "next/server";
import {enforceSameOriginPost} from "@zoeskoul/platform-server/http";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {rateLimit} from "@zoeskoul/platform-server/security/ratelimit";
import {checkV1Feature} from "@/lib/billing/v1FeatureAccess";
import {loadCurrentBuildAccessSnapshot} from "@/lib/build/currentBuildAccess";
import {productionHostedRequest,productionHostedScope} from "@/lib/build/hostedProductionPolicy";
import {cloudflareCustomHostnameConfig,createCloudflareCustomHostnameProvider} from "@/lib/build/cloudflareCustomHostnameProvider";
import {connectHostedCustomDomain,configureHostedCustomDomains,configureHostedDomainRedirect,HostedCustomDomainError,readHostedCustomDomains,removeHostedCustomDomain} from "@/lib/build/hostedCustomDomain";

export const runtime="nodejs";
export const dynamic="force-dynamic";
const reply=(body:Record<string,unknown>,status=200)=>NextResponse.json(body,{status,headers:{"Cache-Control":"no-store, max-age=0"}});
function failure(error:unknown){
 if(error instanceof HostedCustomDomainError){
  const status=error.code==="CUSTOM_DOMAIN_NOT_FOUND"?404:error.code==="CUSTOM_DOMAIN_INVALID"||error.code==="CUSTOM_DOMAIN_RESERVED"?400:error.code==="CUSTOM_DOMAIN_CONFLICT"||error.code==="CUSTOM_DOMAIN_PROJECT_NOT_PUBLISHED"?409:503;
  return reply({ok:false,code:error.code},status);
 }
 return reply({ok:false,code:"CUSTOM_DOMAIN_UNAVAILABLE"},503);
}
async function scope(req:Request,projectId:string){
 const access=await loadCurrentBuildAccessSnapshot(req,{requireAuthority:true});if(!access.userId)return null;
 const hosted=productionHostedScope(projectId,access.userId,process.env),request=productionHostedRequest(req,projectId,process.env);
 if(!hosted||!request)return null;
 const owned=await prisma.buildProject.findFirst({where:{id:projectId,status:{not:"archived"},stackId:"tanstack-start-v1",codeProject:{ownerId:access.userId,archivedAt:null}},select:{id:true}});
 return owned?{ownerId:access.userId,projectId}:null;
}
export async function GET(req:Request,ctx:{params:Promise<{buildProjectId:string}>}){
 const {buildProjectId}=await ctx.params,owned=await scope(req,buildProjectId);if(!owned)return reply({ok:false,code:"BUILD_FORBIDDEN"},403);
 const denial=await checkV1Feature(owned.ownerId,"custom_domain");
 try{
  // The globe reads the existing owner-scoped projection without reconciling
  // Cloudflare or writing domain operation state on every editor load.
  if(new URL(req.url).searchParams.get("view")==="link"){
   if(denial||process.env.ZOEBUILD_CUSTOM_DOMAINS_ENABLED!=="1")return reply({ok:true,customDomainUrl:null});
   const settings=await readHostedCustomDomains(prisma,owned);
   return reply({ok:true,customDomainUrl:preferredCustomDomainUrl(settings.domains,settings.primaryHostname,true)});
  }
  let provider,providerAvailable=true;
  try{const config=cloudflareCustomHostnameConfig(process.env);provider=createCloudflareCustomHostnameProvider(config);}catch{providerAvailable=false;}
  let settings;
  try{settings=await readHostedCustomDomains(prisma,owned,provider);}catch{providerAvailable=false;settings=await readHostedCustomDomains(prisma,owned);}
  return reply({ok:true,...settings,domain:settings.domains[0]??null,providerAvailable,connectAllowed:!denial,denialCode:denial?.code??null});
 }catch(error){return failure(error);}
}
export async function POST(req:Request,ctx:{params:Promise<{buildProjectId:string}>}){
 if(!enforceSameOriginPost(req))return reply({ok:false,code:"BUILD_FORBIDDEN"},403);
 const {buildProjectId}=await ctx.params,owned=await scope(req,buildProjectId);if(!owned)return reply({ok:false,code:"BUILD_FORBIDDEN"},403);
 const length=req.headers.get("content-length");if(length&&(!/^\d+$/.test(length)||Number(length)>2048))return reply({ok:false,code:"CUSTOM_DOMAIN_INVALID"},400);
 const raw=await req.text();if(raw.length>2048)return reply({ok:false,code:"CUSTOM_DOMAIN_INVALID"},400);
 let body:unknown;try{body=JSON.parse(raw);}catch{return reply({ok:false,code:"CUSTOM_DOMAIN_INVALID"},400);}
 if(!body||typeof body!=="object"||Array.isArray(body))return reply({ok:false,code:"CUSTOM_DOMAIN_INVALID"},400);
 const input=body as Record<string,unknown>,action=input.action;
 if(typeof action!=="string"||!["connect","remove","reconcile","configure","redirect"].includes(action)||Object.keys(input).some(key=>!["action","hostname","redirectEnabled","destination"].includes(key))||action==="reconcile"&&"hostname" in input||action!=="configure"&&"redirectEnabled" in input||action!=="redirect"&&"destination" in input)return reply({ok:false,code:"CUSTOM_DOMAIN_INVALID"},400);
 if((action==="connect"||action==="configure"||action==="redirect"||"hostname" in input)&&typeof input.hostname!=="string"||action==="configure"&&typeof input.redirectEnabled!=="boolean"||action==="redirect"&&input.destination!==null&&typeof input.destination!=="string")return reply({ok:false,code:"CUSTOM_DOMAIN_INVALID"},400);
 const limited=await rateLimit(`zoebuild-custom-domain:${owned.ownerId}:${owned.projectId}`,{bucket:"zoebuild-custom-domain",limit:20,window:"1 h"});if(!limited.ok)return reply({ok:false,code:"BUILD_RATE_LIMITED"},429);
 try{
  if(action==="reconcile"){
   const config=cloudflareCustomHostnameConfig(process.env),provider=createCloudflareCustomHostnameProvider(config);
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
  const config=cloudflareCustomHostnameConfig(process.env,true),provider=createCloudflareCustomHostnameProvider(config);
  if(action==="remove"){
   const result=await removeHostedCustomDomain(prisma,owned,provider,input.hostname as string|undefined);
   return reply({ok:true,result,...await readHostedCustomDomains(prisma,owned)});
  }
  const domain=await connectHostedCustomDomain(prisma,owned,input.hostname as string,config.cnameTarget,provider);
  return reply({ok:true,domain,...await readHostedCustomDomains(prisma,owned)});
 }catch(error){return failure(error);}
}
