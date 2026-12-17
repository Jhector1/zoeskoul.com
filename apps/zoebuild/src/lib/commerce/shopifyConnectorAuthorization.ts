import "server-only";
import type {PrismaClient,Prisma} from "@zoeskoul/db";
import {SHOPIFY_PREVIEW_CAPABILITIES} from "./shopifyPreviewRouting";
import {parseShopifyPermissionPlan,shopifyPermissionFlags} from "./shopifyPermissionPlan";
import {requestedShopifyOAuthScopes} from "./shopifyOAuthRouteFlow";
import {shopifyEffectiveAccessScopes} from "./shopifyEffectiveAccessScopes";
import {requireSharedShopifyCommerceBinding,shopifyApplicationId,shopifySharedProjectProjection} from "./shopifySharedCommerceBinding";
import {listReusableShopifyInstallations,bindReusableShopifyInstallation} from "./shopifySharedInstallation";
import {enforceSameOriginPost} from "@zoeskoul/platform-server/http";
import {rateLimit} from "@zoeskoul/platform-server/security/ratelimit";
import {readWaitingConnector,type ConnectorExecutionScope} from "../integrations/connectorAuthorizationWaiting";
import type {ConnectorRequirement,ConnectorAuthorizationView} from "../integrations/connectorAuthorizationContract";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {resolveZoeBuildOrigins} from "@/lib/appOrigins";
import {requireShopifyOAuthOwnedProject,ensureShopifyOAuthOwnedStore,ShopifyOAuthRouteAccessError} from "./shopifyOAuthRouteAccess";
import {configuredShopifyInstallationUrl} from "./shopifyInstallationContext";
import {SHOPIFY_PERMISSION_GROUPS} from "./shopifyPermissionPlan";
import {boundShopifyPreviewRouting} from "./shopifyBoundPreviewRouting";
export function validShopifyRequirement(r:ConnectorRequirement){return r.connectorId==="shopify"&&parseShopifyPermissionPlan(r.capabilities)!==null&&(r.resourceHint===null||/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.myshopify\.com$/.test(r.resourceHint));}
export async function readWaitingShopify(client:Pick<Prisma.TransactionClient,"buildRun">,scope:ConnectorExecutionScope){const waiting=await readWaitingConnector(client,scope,"shopify");if(!waiting)return null;if(!validShopifyRequirement(waiting.requirement))throw Error("CONNECTOR_REQUIREMENT_INVALID");return {...waiting,plan:{permissions:parseShopifyPermissionPlan(waiting.requirement.capabilities)!,expectedHostname:waiting.requirement.resourceHint}};}
/** Read-only observation of the owner-bound vault. No external mutation or token output. */
async function inspectShopifyAuthorization(client:PrismaClient,scope:ConnectorExecutionScope,requirement:ConnectorRequirement){
 const store=await client.commerceStore.findUnique({where:{buildProjectId:scope.buildProjectId},select:{id:true,status:true}});if(!store||!(store.status==="draft"||store.status==="active"))return null;
 const c=await client.commerceProviderConnection.findUnique({where:{storeId_provider_environment:{storeId:store.id,provider:"shopify",environment:"test"}},select:{id:true,status:true,externalAccountRef:true,credentialsSecretRef:true,storefrontSecretRef:true}});
 if(!c||c.status!=="active"||!c.externalAccountRef||c.credentialsSecretRef||c.storefrontSecretRef)return null;
 const observed=await requireSharedShopifyCommerceBinding(client,{buildProjectId:scope.buildProjectId,storeId:store.id,ownerId:scope.ownerId,environment:"test",connectionId:c.id,required:[]});
 const granted=shopifyEffectiveAccessScopes(observed.scopes),permissions=parseShopifyPermissionPlan(requirement.capabilities);
 if(!permissions||observed.bindingId!==c.externalAccountRef||observed.connectionId!==c.id||requirement.resourceHint&&requirement.resourceHint!==observed.hostname||!requestedShopifyOAuthScopes(shopifyPermissionFlags(permissions)).every(scope=>granted.includes(scope)))return null;
 return {store,c,accountLabel:observed.hostname,observed};
}
export async function routeWaitingShopify(client:PrismaClient,input:ConnectorExecutionScope,requirement:ConnectorRequirement):Promise<boolean>{
 const waiting=await readWaitingShopify(client,input);if(!waiting||JSON.stringify(waiting.requirement)!==JSON.stringify(requirement))return false;
 const observation=await inspectShopifyAuthorization(client,input,requirement);if(!observation)return false;
 const {store,c,observed}=observation;
 return client.$transaction(async tx=>{
  const rows=await tx.$queryRaw<Array<{id:string}>>`SELECT b.id FROM "BuildProject" b JOIN "CodeProject" c ON c.id=b."codeProjectId" WHERE b.id=${input.buildProjectId} AND c."ownerId"=${input.ownerId} AND c."archivedAt" IS NULL AND c."currentVersion"=${waiting.sourceVersion} AND b.status<>'archived' AND b."stackId"='tanstack-start-v1' FOR UPDATE OF b FOR SHARE OF c`;
  if(rows.length!==1)return false;
  const fresh=await readWaitingShopify(tx,input);if(!fresh||fresh.id!==waiting.id||fresh.sourceVersion!==waiting.sourceVersion||JSON.stringify(fresh.requirement)!==JSON.stringify(waiting.requirement))return false;
  const current=await tx.commerceProviderConnection.findUnique({where:{id:c.id},select:{storeId:true,provider:true,environment:true,status:true,externalAccountRef:true,credentialsSecretRef:true,storefrontSecretRef:true}});
  if(!current||current.storeId!==store.id||current.provider!=="shopify"||current.environment!=="test"||current.status!=="active"||current.externalAccountRef!==observed.bindingId||current.credentialsSecretRef||current.storefrontSecretRef)return false;
  const grant=await tx.connectorProjectBinding.findFirst({where:{id:observed.bindingId,buildProjectId:input.buildProjectId,ownerId:input.ownerId,installationId:observed.installationId,connectorId:"shopify",environment:"test",capabilities:{hasEvery:requestedShopifyOAuthScopes(shopifyPermissionFlags(waiting.plan.permissions))},installation:{status:"active",credentialRevision:observed.revision,applicationId:observed.scope.applicationId,capabilities:{hasEvery:requestedShopifyOAuthScopes(shopifyPermissionFlags(waiting.plan.permissions))}}},select:{id:true}});
  if(!grant)return false;
  const routes=await tx.commerceProviderRoute.findMany({where:{storeId:store.id,environment:"test"},select:{capability:true,provider:true,connectionId:true}});
  if(SHOPIFY_PREVIEW_CAPABILITIES.every(cap=>routes.some(r=>r.capability===cap&&r.provider==="shopify"&&r.connectionId===c.id)))return true;
  for(const capability of SHOPIFY_PREVIEW_CAPABILITIES)await tx.commerceProviderRoute.upsert({where:{storeId_environment_capability:{storeId:store.id,environment:"test",capability}},create:{storeId:store.id,environment:"test",capability,provider:"shopify",connectionId:c.id},update:{provider:"shopify",connectionId:c.id}});
  return true;
 },{isolationLevel:"Serializable"});
}

/** Provider-specific HTTP adapters delegate to the already owner-fenced routes. */
export const shopifyConnectorAuthorization={
 id:"shopify",validate:validShopifyRequirement, planning:{connectorId:"shopify",capabilities:[...SHOPIFY_PERMISSION_GROUPS],base:"Catalog, inventory and storefront checkout (empty optional capability list). Never ask for optional write access for generated project images; order administration and protected customer data are not available through this adapter.",resourceHint:"Only an explicitly requested exact myshopify.com hostname, otherwise null"},
 isAuthorized:async(client:PrismaClient,scope:ConnectorExecutionScope,r:ConnectorRequirement)=>validShopifyRequirement(r)&&!!await inspectShopifyAuthorization(client,scope,r),
 prepare:async(client:PrismaClient,scope:ConnectorExecutionScope,r:ConnectorRequirement)=>validShopifyRequirement(r)&&await routeWaitingShopify(client,scope,r)&&await boundShopifyPreviewRouting(client,scope.buildProjectId),
 async status(request:Request,projectId:string){
  const reply=(body:Record<string,unknown>,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"no-store"}});
  try{
   const {userId,project}=await requireShopifyOAuthOwnedProject(prisma,request,projectId,"test");
   const executionId=new URL(request.url).searchParams.get("executionId");
   const waiting=executionId?await readWaitingShopify(prisma,{buildProjectId:projectId,ownerId:userId,executionId,sourceVersion:project.sourceVersion}):null;
   const available=!!configuredShopifyInstallationUrl(resolveZoeBuildOrigins().zoebuildOrigin,"test");
   const requirement=waiting?.requirement??{connectorId:"shopify",capabilities:[],resourceHint:null};
   let observation:Awaited<ReturnType<typeof inspectShopifyAuthorization>>=null;
   try{observation=await inspectShopifyAuthorization(prisma,{buildProjectId:projectId,ownerId:userId},requirement);}catch{/* no confirmed authorization; never disclose the vault failure */}
   const connections: {id:string;label:string}[]=[];
   if(waiting&&!observation&&process.env.ZOEBUILD_SHOPIFY_CLIENT_ID?.trim()){
    const scope={buildProjectId:projectId,ownerId:userId,environment:"test" as const,applicationId:shopifyApplicationId()};
    const slot=await prisma.connectorProjectBinding.findUnique({where:{buildProjectId_connectorId_environment:{buildProjectId:projectId,connectorId:"shopify",environment:"test"}},select:{installationId:true}});
    const rows=await listReusableShopifyInstallations(prisma,{...scope,required:requestedShopifyOAuthScopes(shopifyPermissionFlags(waiting.plan.permissions))});
    for(const row of rows){if((!slot||slot.installationId===row.id)&&(!requirement.resourceHint||requirement.resourceHint===row.accountLabel))connections.push({id:row.id,label:row.accountLabel});if(connections.length===100)break;}
   }
   const state=observation?"authorized":available||connections.length?"authorization-required":"unavailable";
   const view:ConnectorAuthorizationView={name:"Shopify",description:"Products, inventory and checkout",state,accountLabel:observation?.accountLabel??null,canAuthorize:available&&(!executionId||!!waiting),connections};return reply({ok:true,...view});
  }catch(error){return reply({ok:false,code:"CONNECTOR_STATUS_UNAVAILABLE"},error instanceof ShopifyOAuthRouteAccessError?error.status:503);}
 },
 async select(request:Request,projectId:string,installationId:string){
  const reply=(body:Record<string,unknown>,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"no-store"}});
  if(!enforceSameOriginPost(request)||request.headers.get("origin")!==resolveZoeBuildOrigins().zoebuildOrigin)return reply({ok:false,code:"BUILD_FORBIDDEN"},403);
  try{
   const {userId,project}=await requireShopifyOAuthOwnedProject(prisma,request,projectId,"test");
   const executionId=new URL(request.url).searchParams.get("executionId");
   if(!executionId)return reply({ok:false,code:"CONNECTOR_AUTHORIZATION_SCOPE_CHANGED"},409);
   const waiting=await readWaitingShopify(prisma,{buildProjectId:projectId,ownerId:userId,executionId,sourceVersion:project.sourceVersion});
   if(!waiting)return reply({ok:false,code:"CONNECTOR_AUTHORIZATION_SCOPE_CHANGED"},409);
   const limited=await rateLimit(`zoebuild-connector-bind:${userId}:${projectId}:shopify`,{bucket:"zoebuild-connector-bind",limit:20,window:"1 h"}).catch(()=>null);
   if(!limited||!limited.ok)return reply({ok:false,code:"CONNECTOR_BIND_UNAVAILABLE"},limited?429:503);
   const scope={buildProjectId:projectId,ownerId:userId,environment:"test" as const,applicationId:shopifyApplicationId()};
   const required=requestedShopifyOAuthScopes(shopifyPermissionFlags(waiting.plan.permissions));
   const choices=await listReusableShopifyInstallations(prisma,{...scope,required});
   if(!choices.some(c=>c.id===installationId&&(!waiting.requirement.resourceHint||c.accountLabel===waiting.requirement.resourceHint)))return reply({ok:false,code:"CONNECTOR_BIND_UNAVAILABLE"},409);
   const storeId=await ensureShopifyOAuthOwnedStore(prisma,{userId,buildProjectId:projectId,environment:"test"});
   const projectBinding=shopifySharedProjectProjection(scope,storeId);
   await bindReusableShopifyInstallation(prisma,{...scope,installationId,required,project:async(tx,binding)=>{
    // The authority already holds the project lock. Fence the exact waiting operation and source again in this transaction.
    const current=await tx.buildProject.findFirst({where:{id:projectId,status:{not:"archived"},codeProject:{ownerId:userId,archivedAt:null,currentVersion:waiting.sourceVersion}},select:{id:true}});
    const fresh=await readWaitingShopify(tx,{...scope,executionId,sourceVersion:waiting.sourceVersion});
    if(!current||!fresh||fresh.id!==waiting.id||JSON.stringify(fresh.requirement)!==JSON.stringify(waiting.requirement)||binding.installationId!==installationId||(fresh.requirement.resourceHint&&fresh.requirement.resourceHint!==binding.externalResourceId))throw Error("CONNECTOR_AUTHORIZATION_SCOPE_CHANGED");
    await projectBinding(tx,binding);
   }});
   return reply({ok:true,authorization:{kind:"bound"}});
  }catch(error){return reply({ok:false,code:"CONNECTOR_BIND_UNAVAILABLE"},error instanceof ShopifyOAuthRouteAccessError?error.status:409);}
 },
 async begin(request:Request,projectId:string){const {POST}=await import("../../app/api/build/projects/[buildProjectId]/commerce/providers/shopify/oauth/[environment]/start/route");return POST(request,{params:Promise.resolve({buildProjectId:projectId,environment:"test"})});}
};
