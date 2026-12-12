import "server-only";
import type {Prisma,PrismaClient} from "@zoeskoul/db";
import {getShopifyCommerceAccessScopes} from "@zoeskoul/build-imports";
import type {ConnectorBindingProjection} from "../integrations/connectorInstallationAuthority";
import {observeSharedShopifyBinding,createShopifySharedRemote, type ShopifySharedScope} from "./shopifySharedInstallation";
import {createShopifyOAuthTransport} from "./shopifyOAuthTransport";
const deny=():never=>{throw Error("SHOPIFY_SHARED_COMMERCE_BINDING_UNAVAILABLE");};
export function shopifyApplicationId(){const id=process.env.ZOEBUILD_SHOPIFY_CLIENT_ID?.trim();if(!id)return deny();return id;}
export function shopifySharedProjectProjection(scope:ShopifySharedScope,storeId:string):ConnectorBindingProjection {
 return async(tx,binding)=>{
  const store=await tx.commerceStore.findUnique({where:{buildProjectId:scope.buildProjectId},select:{id:true,status:true}});
  if(!store||store.id!==storeId||!(store.status==="active"||store.status==="draft"))return deny();
  const key={storeId,provider:"shopify",environment:scope.environment} as const;
  const old=await tx.commerceProviderConnection.findUnique({where:{storeId_provider_environment:key},select:{id:true,externalAccountRef:true,credentialsSecretRef:true,storefrontSecretRef:true}});
  // Never silently overwrite a pre-cutover connection or different binding.
  if(old&&(old.credentialsSecretRef||old.storefrontSecretRef||(old.externalAccountRef&&old.externalAccountRef!==binding.id)))return deny();
  await tx.commerceProviderConnection.upsert({where:{storeId_provider_environment:key},create:{...key,status:"active",externalAccountRef:binding.id},update:{status:"active",externalAccountRef:binding.id,credentialsSecretRef:null,storefrontSecretRef:null}});
 };
}
export async function requireSharedShopifyCommerceBinding(client:PrismaClient,input:{buildProjectId:string;storeId:string;environment:"test"|"live";connectionId?:string;ownerId?:string;required:readonly string[];applicationId?:string}) {
 const project=await client.buildProject.findFirst({where:{id:input.buildProjectId,status:{not:"archived"},codeProject:{archivedAt:null,...(input.ownerId?{ownerId:input.ownerId}:{})},commerceStore:{id:input.storeId}},select:{codeProject:{select:{ownerId:true}}}});
 if(!project)return deny();
 const scope:ShopifySharedScope={buildProjectId:input.buildProjectId,ownerId:project.codeProject.ownerId,applicationId:input.applicationId??shopifyApplicationId(),environment:input.environment};
 const observed=await observeSharedShopifyBinding(client,{...scope,required:input.required});
 const row=await client.commerceProviderConnection.findUnique({where:{storeId_provider_environment:{storeId:input.storeId,provider:"shopify",environment:input.environment}},select:{id:true,status:true,externalAccountRef:true,credentialsSecretRef:true,storefrontSecretRef:true}});
 if(!row||row.status!=="active"||(input.connectionId&&row.id!==input.connectionId)||row.externalAccountRef!==observed.bindingId||row.credentialsSecretRef||row.storefrontSecretRef)return deny();
 return {...observed,scope,connectionId:row.id};
}
export function shopifySharedRemotePorts(input:{clientId?:string;clientSecret?:string;fetchImpl?:typeof fetch}={}){
 const clientId=input.clientId??shopifyApplicationId(),clientSecret=input.clientSecret??process.env.ZOEBUILD_SHOPIFY_CLIENT_SECRET;
 if(!clientSecret)return deny();
 return {remote:createShopifySharedRemote(input.fetchImpl),authorizationPort:createShopifyOAuthTransport({clientId,clientSecret,requiredScopes:getShopifyCommerceAccessScopes(),validateCallback:async()=>{deny();},fetchImpl:input.fetchImpl})};
}

export async function disconnectSharedShopifyCommerceProject(client:PrismaClient,input:{buildProjectId:string;storeId:string;environment:"test"|"live"}){
 return client.$transaction(async tx=>{
  const project=await tx.buildProject.findFirst({where:{id:input.buildProjectId,status:{not:"archived"},codeProject:{archivedAt:null},commerceStore:{id:input.storeId}},select:{codeProject:{select:{ownerId:true}}}});
  if(!project)return deny();
  const ownerId=project.codeProject.ownerId;
  const lock=await tx.$queryRaw<Array<{id:string}>>`SELECT b.id FROM "BuildProject" b JOIN "CodeProject" c ON c.id=b."codeProjectId" WHERE b.id=${input.buildProjectId} AND c."ownerId"=${ownerId} AND c."archivedAt" IS NULL AND b.status<>'archived' FOR UPDATE OF b FOR SHARE OF c`;
  if(lock.length!==1)return deny();
  const key={storeId:input.storeId,provider:"shopify",environment:input.environment} as const;
  const row=await tx.commerceProviderConnection.findUnique({where:{storeId_provider_environment:key},select:{id:true,externalAccountRef:true,credentialsSecretRef:true,storefrontSecretRef:true,webhookSecretRef:true}});
  const binding=await tx.connectorProjectBinding.findUnique({where:{buildProjectId_connectorId_environment:{buildProjectId:input.buildProjectId,connectorId:"shopify",environment:input.environment}},include:{installation:true}});
  if(!row&&!binding)return {provider:"shopify",environment:input.environment,status:"disconnected" as const};
  if(!row||row.credentialsSecretRef||row.storefrontSecretRef||row.webhookSecretRef||(!binding&&row.externalAccountRef)||(binding&&(row.externalAccountRef!==binding.id||binding.ownerId!==ownerId||binding.installation.ownerId!==ownerId||binding.installation.applicationId!==shopifyApplicationId())))return deny();
  await tx.commerceProviderRoute.deleteMany({where:{storeId:input.storeId,environment:input.environment,provider:"shopify",connectionId:row.id}});
  if(binding){const result=await tx.connectorProjectBinding.deleteMany({where:{id:binding.id,ownerId,buildProjectId:input.buildProjectId}});if(result.count!==1)return deny();}
  await tx.commerceProviderConnection.update({where:{id:row.id},data:{status:"disconnected",externalAccountRef:null}});
  return {provider:"shopify",environment:input.environment,status:"disconnected" as const};
 },{isolationLevel:"Serializable"});
}
