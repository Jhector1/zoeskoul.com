import "server-only";
import type {PrismaClient} from "@zoeskoul/db";
import type {BuildSecretStore} from "@zoeskoul/platform-server/security/buildSecretStore";
import {observeShopifyOwnerDiscovery,mutateShopifyOwnerContent,publishShopifyOwnerFile} from "./shopifyOwnerContent";
import {shopifyMutationIdentity,prismaShopifyMutationJournal,runShopifyMutation} from "./shopifyMutationJournal";
import type {WriteRequest} from "./shopifyContentWrites";
import type {ShopifyFilePublishRequest} from "./shopifyFilePublishContract";
import type {PublishSource} from "./shopifyFilePublish";
type Scope={buildProjectId:string;storeId:string;actorUserId:string;secretStore:BuildSecretStore;clientId?:string;clientSecret?:string;authorize:()=>Promise<boolean>;expectedBinding?:string};
type Command={write:WriteRequest;source?:never}|{write:ShopifyFilePublishRequest;source:PublishSource};
export async function executeShopifyOwnerMutation(client:PrismaClient,scope:Scope,command:Command){
 const {write,source}=command;
 if(!await scope.authorize())throw Error("SHOPIFY_CONTENT_TARGET_CHANGED");
 const observed=await observeShopifyOwnerDiscovery(client,scope);
 if(scope.expectedBinding!==undefined&&observed.binding!==scope.expectedBinding)throw Error("SHOPIFY_CONTENT_TARGET_CHANGED");
 if(observed.hostname!==write.shop)throw Error("SHOPIFY_CONTENT_TARGET_CHANGED");
 const required:Record<typeof write.method,string[]>={"definitions.create":["write_metaobject_definitions"],"entries.create":["write_metaobjects"],"entries.update":["read_metaobjects","write_metaobjects"],"productMetafields.set":["write_products"],"files.publish":["read_files","write_files"]};
 if(!required[write.method].every(s=>observed.scopes.includes(s)))throw Error("SHOPIFY_CONTENT_SCOPE_REQUIRED");
 const identity=shopifyMutationIdentity({buildProjectId:scope.buildProjectId,storeId:scope.storeId,actorUserId:scope.actorUserId,binding:observed.binding},write,source?.sha256);
 const authorize=async()=>await scope.authorize()&&(await observeShopifyOwnerDiscovery(client,scope)).binding===observed.binding;
 return runShopifyMutation({identity,journal:prismaShopifyMutationJournal(client),authorize,dispatch:async()=>{
  if(write.method==="files.publish"){
   if(!source||source.assetId!==write.input.assetId)throw Error("SHOPIFY_FILE_INPUT_INVALID");
   return publishShopifyOwnerFile(client,{...scope,binding:observed.binding,confirmedShop:write.shop,source,authorize});
  }
  return mutateShopifyOwnerContent(client,{...scope,binding:observed.binding,write,authorize});
 }});
}
