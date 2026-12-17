import "server-only";
import type {PrismaClient} from "@zoeskoul/db";
import {requireSharedShopifyCommerceBinding} from "./shopifySharedCommerceBinding";
import {SHOPIFY_PREVIEW_CAPABILITIES} from "./shopifyPreviewRouting";

/** Read only. All six preview capabilities must bind one active Shopify
 * connection for this store, with both vault references. Runtime adapters still
 * resolve and validate actual credentials on every operation. */
export async function boundShopifyPreviewRouting(client:PrismaClient,buildProjectId:string,expected?:Readonly<{storeId:string;connectionId:string}>):Promise<boolean>{
 const store=await client.commerceStore.findUnique({where:{buildProjectId},select:{id:true,status:true,providerRoutes:{where:{environment:"test"},select:{capability:true,provider:true,connectionId:true,connection:{select:{id:true,storeId:true,environment:true,provider:true,status:true,externalAccountRef:true,credentialsSecretRef:true,storefrontSecretRef:true}}}}}});
 if(!store||!(store.status==="draft"||store.status==="active")||expected&&store.id!==expected.storeId)return false;
 const matching=store.providerRoutes.filter(r=>SHOPIFY_PREVIEW_CAPABILITIES.some(c=>c===r.capability));
 const connectionId=matching[0]?.connectionId;
 const routesMatch=Boolean(connectionId)&&(!expected||connectionId===expected.connectionId)&&matching.length===SHOPIFY_PREVIEW_CAPABILITIES.length&&SHOPIFY_PREVIEW_CAPABILITIES.every(c=>matching.filter(r=>r.capability===c).length===1)&&matching.every(r=>r.connectionId===connectionId&&r.provider==="shopify"&&r.connection?.id===connectionId&&r.connection.storeId===store.id&&r.connection.environment==="test"&&r.connection.provider==="shopify"&&r.connection.status==="active"&&!!r.connection.externalAccountRef&&!r.connection.credentialsSecretRef&&!r.connection.storefrontSecretRef);
 if(!routesMatch||!connectionId)return false;
 try{const bound=await requireSharedShopifyCommerceBinding(client,{buildProjectId,storeId:store.id,environment:"test",connectionId,required:[]});return matching.every(r=>r.connection?.externalAccountRef===bound.bindingId);}catch{return false;}
}
