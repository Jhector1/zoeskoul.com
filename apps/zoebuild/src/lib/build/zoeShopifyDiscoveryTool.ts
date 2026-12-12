import "server-only";
import type {PrismaClient} from "@zoeskoul/db";
import {resolveCommerceProvider} from "@/lib/commerce/commerceProviderResolver";
import {readShopifyPreviewContent} from "@/lib/commerce/shopifyCommerceRuntimeAdapter";
import {boundShopifyPreviewRouting} from "@/lib/commerce/shopifyBoundPreviewRouting";
import {createBuildSecretStore} from "@zoeskoul/platform-server/security/buildSecretStore";
import {observeShopifyOwnerDiscovery,discoverBoundShopifyOwnerContent} from "@/lib/commerce/shopifyOwnerContent";
import {parseProposedShopifyContent,parseProposedShopifyMedia,readShopifyApprovalAsset,shopifyApprovalScopes,readShopifyApprovalReceipt,type ShopifyApprovalProposal} from "./zoeShopifyApproval";
import {isShopifyStorefrontDiscovery,parseShopifyDiscoveryAction,projectShopifyDiscovery,type ShopifyDiscoveryAction} from "./zoeShopifyDiscoveryContract";
type Scope={client:PrismaClient;buildProjectId:string;authorize:()=>Promise<boolean>;expectedBinding?:string;admitRead:()=>Promise<boolean>;approvalActor?:string;mediaApproval?:true};
export async function shopifyAgentPreviewRoutingMatches(client:PrismaClient,buildProjectId:string,storeId:string,connectionId:string){
 return boundShopifyPreviewRouting(client,buildProjectId,{storeId,connectionId});
}
export async function createZoeShopifyDiscoveryTool(input:Scope){
 const {client,buildProjectId,authorize,expectedBinding}=input;
 const store=await client.commerceStore.findUnique({where:{buildProjectId},select:{id:true}});
 if(!store||!await authorize())return null;
 const scope={buildProjectId,storeId:store.id,secretStore:createBuildSecretStore({prisma:client}),clientId:process.env.ZOEBUILD_SHOPIFY_CLIENT_ID,clientSecret:process.env.ZOEBUILD_SHOPIFY_CLIENT_SECRET};
 const assertRouting=(connectionId:string)=>shopifyAgentPreviewRoutingMatches(client,buildProjectId,store.id,connectionId);
 const observe=()=>observeShopifyOwnerDiscovery(client,scope);
 const observed=await observe().catch(()=>null);
 if(!observed||expectedBinding&&expectedBinding!==observed.binding||!await assertRouting(observed.connectionId))return null;
 const binding=observed.binding;
 const assertCurrent=async()=>{if(!await authorize()||!await assertRouting(observed.connectionId)||(await observe().catch(()=>null))?.binding!==binding)throw Error("SHOPIFY_DISCOVERY_SCOPE_CHANGED");};
 const approvalActor=input.approvalActor;
 const mediaApproval=input.mediaApproval===true&&!!approvalActor&&["read_files","write_files"].every(s=>observed.scopes.includes(s));
 const approval=approvalActor?{
  ...(mediaApproval?{media:true as const}:{}),
  propose:async(query:string):Promise<ShopifyApprovalProposal|null>=>{await assertCurrent();const write=parseProposedShopifyContent(query,observed.hostname);if(write)return shopifyApprovalScopes(write).every(s=>observed.scopes.includes(s))?write:null;
   if(!mediaApproval)return null;const file=parseProposedShopifyMedia(query,observed.hostname);if(!file||!await input.admitRead())return null;
   const proposal=await readShopifyApprovalAsset(client,{buildProjectId,actorUserId:approvalActor},file);await assertCurrent();return proposal;
  },
  receipt:async(write:ShopifyApprovalProposal)=>{await assertCurrent();if(write.shop!==observed.hostname||write.method==="files.publish"&&!mediaApproval||!shopifyApprovalScopes(write).every(s=>observed.scopes.includes(s)))return null;const receipt=await readShopifyApprovalReceipt(client,{buildProjectId,storeId:store.id,actorUserId:approvalActor,binding},write);await assertCurrent();return receipt?.state==="confirmed"?receipt:null;}
 }:undefined;
 return {binding,assertCurrent,approval,read:async(action:ShopifyDiscoveryAction)=>{
  const parsed=parseShopifyDiscoveryAction(action);if(!parsed)return {error:"SHOPIFY_DISCOVERY_INPUT_INVALID"};
  await assertCurrent();
  if(parsed.method==="files.list"&&!observed.files||parsed.method==="definitions.list"&&!observed.definitions)return {error:"SHOPIFY_CONTENT_SCOPE_REQUIRED"};
  if(!await input.admitRead())return {error:"SHOPIFY_DISCOVERY_RATE_LIMITED"};
  let result:unknown;
  try{
   if(isShopifyStorefrontDiscovery(parsed.method)){
    const owner=await resolveCommerceProvider(client,{buildProjectId,surface:"preview",capability:"catalog"});
    if(owner.provider!=="shopify"||owner.environment!=="test"||owner.storeId!==store.id||owner.connection.id!==observed.connectionId)throw Error("SHOPIFY_DISCOVERY_SCOPE_CHANGED");
    await assertCurrent();
    result=await readShopifyPreviewContent(client,{buildProjectId,provider:owner.provider,environment:owner.environment,connection:owner.connection,secretStore:scope.secretStore},parsed.method,parsed.input);
   }else result=await discoverBoundShopifyOwnerContent(client,{...scope,binding,authorize:async()=>{await assertCurrent();return true;},method:parsed.method,input:parsed.input});
  }
  catch{await assertCurrent();return {error:"SHOPIFY_DISCOVERY_UNAVAILABLE"};}
  await assertCurrent();
  try{const projected=projectShopifyDiscovery(parsed.method,result);if(projected.nextCursor!==null&&projected.nextCursor===parsed.input.after)throw Error("SHOPIFY_DISCOVERY_CURSOR_STALLED");return projected;}catch{return {error:"SHOPIFY_DISCOVERY_RESPONSE_INVALID"};}
 }};
}
