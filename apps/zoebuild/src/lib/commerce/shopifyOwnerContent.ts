import "server-only";
import {createHash} from "node:crypto";
import type {PrismaClient} from "@zoeskoul/db";
import type {BuildSecretStore} from "@zoeskoul/platform-server/security/buildSecretStore";
import {requireSharedShopifyCommerceBinding,shopifySharedRemotePorts} from "./shopifySharedCommerceBinding";
import {resolveSharedShopifyAdminCredential} from "./shopifySharedInstallation";
import {readShopifyAdminDiscovery} from "./shopifyContentReads";
import type {DiscoveryMethod} from "./shopifyContentContract";
import {object} from "./shopifyStorefrontDomain";
import {writeShopifyAdminContent,type WriteRequest} from "./shopifyContentWrites";
import {publishShopifyFile,type PublishSource} from "./shopifyFilePublish";
type OwnerScope={buildProjectId:string;storeId:string;secretStore:BuildSecretStore;clientId?:string;clientSecret?:string;fetchImpl?:typeof fetch};
type AdminOptions={confirmedShop:string;authorize:()=>Promise<boolean>;discoveryBinding?:string};
const deny=()=>{throw new Error("SHOPIFY_OWNER_CONTENT_UNAVAILABLE");};
function ownerAdminExecutor(client:PrismaClient,scope:OwnerScope,options?:AdminOptions){
 const {buildProjectId,storeId}=scope;
 const load=()=>requireSharedShopifyCommerceBinding(client,{buildProjectId,storeId,environment:"test",required:[],applicationId:scope.clientId});
 const binding=(current:Awaited<ReturnType<typeof load>>)=>createHash("sha256").update(JSON.stringify([buildProjectId,storeId,current.connectionId,current.bindingId,current.installationId,current.hostname,[...current.scopes].sort()])).digest("hex");
 const observe=async()=>{const current=await load();return {binding:binding(current),connectionId:current.connectionId,hostname:current.hostname,scopes:current.scopes,files:current.scopes.includes("read_files"),definitions:current.scopes.includes("read_metaobject_definitions")};};
 let boundIdentity:string|undefined;
 let lastRevision:number|undefined;
 const assertTransfer=async()=>{const current=await load();if(!options||!boundIdentity||binding(current)!==boundIdentity||current.revision!==lastRevision||current.hostname!==options.confirmedShop||(options.discoveryBinding!==undefined&&binding(current)!==options.discoveryBinding)||!current.scopes.includes("write_files")||!await options.authorize())throw Error("SHOPIFY_CONTENT_TARGET_CHANGED");};
 const execute=async(document:string,variables:Record<string,unknown>,requiredScope:string)=>{
 const before=await load();const identity=binding(before);
 if(options?.discoveryBinding&&identity!==options.discoveryBinding)throw Error("SHOPIFY_CONTENT_TARGET_CHANGED");
 if(options&&(before.hostname!==options.confirmedShop||!await options.authorize()||(boundIdentity!==undefined&&boundIdentity!==identity)||(lastRevision!==undefined&&lastRevision!==before.revision)))throw Error("SHOPIFY_CONTENT_TARGET_CHANGED");
 if(!before.scopes.includes(requiredScope))throw Error("SHOPIFY_CONTENT_SCOPE_REQUIRED");
 const current=await resolveSharedShopifyAdminCredential(client,{...before.scope,required:[requiredScope],...shopifySharedRemotePorts(scope),expectedBindingId:before.bindingId,expectedInstallationId:before.installationId});
 const checked=await load();if(binding(checked)!==identity||checked.revision!==current.revision||current.hostname!==before.hostname||(lastRevision!==undefined&&lastRevision!==current.revision))return deny();
 if(options&&(current.hostname!==options.confirmedShop||!await options.authorize()))throw Error("SHOPIFY_CONTENT_TARGET_CHANGED");
 if(options)boundIdentity=identity;
 const response=await (scope.fetchImpl??fetch)(`https://${current.hostname}/admin/api/2026-10/graphql.json`,{method:"POST",headers:{"Content-Type":"application/json",Accept:"application/json","X-Shopify-Access-Token":current.accessToken},body:JSON.stringify({query:document,variables}),cache:"no-store",credentials:"omit",redirect:"error",signal:AbortSignal.timeout(10000)});
 if(!response.ok||!response.body||Number(response.headers.get("content-length")||0)>1048576)return deny();
 const reader=response.body.getReader(),chunks:Uint8Array[]=[];let size=0;try{for(;;){const {value,done}=await reader.read();if(done)break;size+=value.byteLength;if(size>1048576){await reader.cancel();return deny();}chunks.push(value);}}finally{reader.releaseLock();}
 const payload=object(JSON.parse(Buffer.concat(chunks).toString("utf8")));if(payload.errors!==undefined&&(!Array.isArray(payload.errors)||payload.errors.length))return deny();
 const latest=await load();if(binding(latest)!==identity||latest.revision!==current.revision||latest.hostname!==current.hostname||!latest.scopes.includes(requiredScope))return deny();
 if(options&&((options.discoveryBinding!==undefined&&binding(latest)!==options.discoveryBinding)||!await options.authorize()))return deny();
 lastRevision=current.revision;
 return object(payload.data);
 };
 return {execute,assertTransfer,observe};
}
export async function discoverShopifyOwnerContent(client:PrismaClient,scope:OwnerScope&{method:DiscoveryMethod;input:Record<string,unknown>}){
 return readShopifyAdminDiscovery(ownerAdminExecutor(client,scope).execute,scope.method,scope.input);
}
export async function mutateShopifyOwnerContent(client:PrismaClient,scope:OwnerScope&{write:WriteRequest;authorize:()=>Promise<boolean>;binding?:string}){
 return writeShopifyAdminContent(ownerAdminExecutor(client,scope,{confirmedShop:scope.write.shop,authorize:scope.authorize,discoveryBinding:scope.binding}).execute,scope.write);
}

export async function publishShopifyOwnerFile(client:PrismaClient,scope:OwnerScope&{confirmedShop:string;authorize:()=>Promise<boolean>;source:PublishSource;binding?:string}){
 const admin=ownerAdminExecutor(client,scope,{confirmedShop:scope.confirmedShop,authorize:scope.authorize,discoveryBinding:scope.binding});
 return publishShopifyFile({execute:admin.execute,assertTransfer:admin.assertTransfer,fetchImpl:scope.fetchImpl,shop:scope.confirmedShop,source:scope.source});
}

/** Private server-side scope observation. No credentials or merchant content returned. */
export async function observeShopifyOwnerDiscovery(client:PrismaClient,scope:OwnerScope){
 return ownerAdminExecutor(client,scope).observe();
}
/** Only the two read-only discovery operations are admitted to the AI port. */
export async function discoverBoundShopifyOwnerContent(client:PrismaClient,scope:OwnerScope&{binding:string;authorize:()=>Promise<boolean>;method:"files.list"|"definitions.list";input:Record<string,unknown>}){
 const observed=await observeShopifyOwnerDiscovery(client,scope);
 if(observed.binding!==scope.binding||!await scope.authorize())throw new Error("SHOPIFY_CONTENT_TARGET_CHANGED");
 const admin=ownerAdminExecutor(client,scope,{confirmedShop:observed.hostname,authorize:scope.authorize,discoveryBinding:scope.binding});
 return readShopifyAdminDiscovery(admin.execute,scope.method,scope.input);
}
