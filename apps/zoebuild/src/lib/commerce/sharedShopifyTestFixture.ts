import {vi} from "vitest";
import {getShopifyCommerceAccessScopes} from "@zoeskoul/build-imports";
import {sealConnectorCredential} from "../integrations/connectorInstallationEnvelope";
import {shopifyEffectiveAccessScopes} from "./shopifyEffectiveAccessScopes";

/** Synthetic persisted records. Exercise the real shared credential resolver,
 * including its authenticated envelope, rather than bypassing it in tests. */
export function sharedShopifyTestFixture(input:{projectId:string;storeId:string;connectionId:string;ownerId?:string;hostname:string;environment?:"test"|"live";scopes?:string[];accessToken?:string}) {
 const key=Buffer.alloc(32,19), applicationId="synthetic-app", ownerId=input.ownerId??"synthetic-owner", environment=input.environment??"test";
 vi.stubEnv("ZOEBUILD_SECRET_MASTER_KEY_B64",key.toString("base64"));
 vi.stubEnv("ZOEBUILD_SHOPIFY_CLIENT_ID",applicationId);
 vi.stubEnv("ZOEBUILD_SHOPIFY_CLIENT_SECRET","synthetic-app-secret");
 const record={shopHostname:input.hostname,buildProjectId:input.projectId,scopes:input.scopes??[],accessToken:input.accessToken??"synthetic-admin-token"};
 const identity={id:"installation-1",ownerId,connectorId:"shopify",applicationId,externalResourceId:input.hostname,environment};
 const connection={id:input.connectionId,status:"active",externalAccountRef:"binding-1",credentialsSecretRef:null,storefrontSecretRef:null};
 const project={id:input.projectId,codeProject:{ownerId}};
 const state={revision:1,status:"active",bindingOwner:ownerId};
 const capabilities=()=>[...new Set(shopifyEffectiveAccessScopes([...getShopifyCommerceAccessScopes(),...record.scopes]))].sort();
 const findFirst=vi.fn(async({where}:{where:any})=>where.id===input.projectId&&where.commerceStore?.id===input.storeId&&(!where.codeProject?.ownerId||where.codeProject.ownerId===ownerId)&&record.buildProjectId===input.projectId?project:null);
 const findBinding=vi.fn(async({where}:{where:any})=>{
  const caps=capabilities(), iw=where.installation;
  if(where.buildProjectId!==input.projectId||where.ownerId!==state.bindingOwner||where.connectorId!=="shopify"||where.environment!==environment||iw.status!==state.status||iw.ownerId!==ownerId||iw.applicationId!==applicationId||iw.environment!==environment||iw.connectorId!=="shopify"||!where.capabilities.hasEvery.every((s:string)=>caps.includes(s))||!iw.capabilities.hasEvery.every((s:string)=>caps.includes(s)))return null;
  return {id:"binding-1",capabilities:caps,installation:{...identity,status:state.status,credentialRevision:state.revision,capabilities:caps,credentialEnvelope:sealConnectorCredential(key,identity,state.revision,{kind:"shopify-shared-installation",version:1,hostname:record.shopHostname,shopId:"gid://shopify/Shop/1",admin:{accessToken:record.accessToken,refreshToken:"synthetic-refresh-token",accessTokenExpiresAt:"2099-01-01T00:00:00.000Z",refreshTokenExpiresAt:"2099-02-01T00:00:00.000Z",scopes:caps},storefrontToken:"synthetic-storefront-token"})}};
 });
 const findUnique=vi.fn(async({where}:{where:any})=>{const k=where.storeId_provider_environment;return k?.storeId===input.storeId&&k.provider==="shopify"&&k.environment===environment?{...connection}:null;});
 const client={buildProject:{findFirst},commerceProviderConnection:{findUnique},connectorProjectBinding:{findFirst:findBinding},$queryRaw:vi.fn(async(_sql:TemplateStringsArray,p:string,o:string)=>p===input.projectId&&o===ownerId&&record.buildProjectId===p?[{id:p}]:[]),$transaction:async(fn:(tx:any)=>Promise<unknown>)=>fn(client)};
 return {client,record,connection,state,project,findUnique,findBinding};
}
