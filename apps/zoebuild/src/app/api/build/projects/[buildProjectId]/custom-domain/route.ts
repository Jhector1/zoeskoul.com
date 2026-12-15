import {NextResponse} from "next/server";
import {enforceSameOriginPost} from "@zoeskoul/platform-server/http";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {rateLimit} from "@zoeskoul/platform-server/security/ratelimit";
import {checkV1Feature} from "@/lib/billing/v1FeatureAccess";
import {loadCurrentBuildAccessSnapshot} from "@/lib/build/currentBuildAccess";
import {productionHostedRequest,productionHostedScope} from "@/lib/build/hostedProductionPolicy";
import {cloudflareCustomHostnameConfig,createCloudflareCustomHostnameProvider} from "@/lib/build/cloudflareCustomHostnameProvider";
import {connectHostedCustomDomain,HostedCustomDomainError,readHostedCustomDomain,removeHostedCustomDomain} from "@/lib/build/hostedCustomDomain";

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
  let provider,providerAvailable=true;
  try{const config=cloudflareCustomHostnameConfig(process.env);provider=createCloudflareCustomHostnameProvider(config);}catch{providerAvailable=false;}
  let domain;
  try{domain=await readHostedCustomDomain(prisma,owned,provider);}catch{providerAvailable=false;domain=await readHostedCustomDomain(prisma,owned);}
  return reply({ok:true,domain,providerAvailable,connectAllowed:!denial,denialCode:denial?.code??null});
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
 if(!["connect","remove","reconcile"].includes(String(action))||Object.keys(input).some(key=>!['action','hostname'].includes(key))||action!=="connect"&&"hostname" in input)return reply({ok:false,code:"CUSTOM_DOMAIN_INVALID"},400);
 if(action==="connect"&&typeof input.hostname!=="string")return reply({ok:false,code:"CUSTOM_DOMAIN_INVALID"},400);
 const limited=await rateLimit(`zoebuild-custom-domain:${owned.ownerId}:${owned.projectId}`,{bucket:"zoebuild-custom-domain",limit:20,window:"1 h"});if(!limited.ok)return reply({ok:false,code:"BUILD_RATE_LIMITED"},429);
 try{
  if(action==="reconcile"){
   const config=cloudflareCustomHostnameConfig(process.env),provider=createCloudflareCustomHostnameProvider(config);
   return reply({ok:true,domain:await readHostedCustomDomain(prisma,owned,provider)});
  }
  const config=cloudflareCustomHostnameConfig(process.env,true),provider=createCloudflareCustomHostnameProvider(config);
  if(action==="remove")return reply({ok:true,result:await removeHostedCustomDomain(prisma,owned,provider)});
  const denial=await checkV1Feature(owned.ownerId,"custom_domain");if(denial)return reply({ok:false,code:denial.code},denial.status);
  return reply({ok:true,domain:await connectHostedCustomDomain(prisma,owned,input.hostname as string,config.cnameTarget,provider)});
 }catch(error){return failure(error);}
}
