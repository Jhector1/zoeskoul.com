import {describe,it,expect,vi,afterEach} from "vitest";
import type {PrismaClient} from "@zoeskoul/db";
const mock=vi.hoisted(()=>({read:vi.fn(),resolve:vi.fn(),storefront:vi.fn()}));
vi.mock("@zoeskoul/platform-server/security/buildSecretStore",async(importOriginal)=>({...await importOriginal<typeof import("@zoeskoul/platform-server/security/buildSecretStore")>(),createBuildSecretStore:()=>({read:mock.read})}));
import {sharedShopifyTestFixture} from "../commerce/sharedShopifyTestFixture";
vi.mock("@/lib/commerce/commerceProviderResolver",()=>({resolveCommerceProvider:mock.resolve}));
vi.mock("@/lib/commerce/shopifyCommerceRuntimeAdapter",()=>({readShopifyPreviewContent:mock.storefront}));
import {createZoeShopifyDiscoveryTool} from "./zoeShopifyDiscoveryTool";
import {SHOPIFY_PREVIEW_CAPABILITIES} from "@/lib/commerce/shopifyPreviewRouting";
function fixture(){
 const f=sharedShopifyTestFixture({projectId:"project",storeId:"store",connectionId:"conn",hostname:"example.myshopify.com",scopes:["read_files","read_metaobject_definitions"],accessToken:"private-token"});
 const record=f.record;
 const connection={...f.connection,storeId:"store",environment:"test",provider:"shopify"};
 const routes=SHOPIFY_PREVIEW_CAPABILITIES.map(capability=>({capability,provider:"shopify",connectionId:"conn",connection:{...connection}}));
 const client=Object.assign(f.client,{commerceStore:{findUnique:vi.fn(async()=>({id:"store",status:"draft",providerRoutes:routes}))}}) as unknown as PrismaClient;
 mock.resolve.mockReset().mockResolvedValue({provider:"shopify",environment:"test",storeId:"store",connection});
 mock.storefront.mockReset().mockResolvedValue({nodes:[{slug:"canvas-bag",variants:[{availableForSale:true}]}],pageInfo:{hasNextPage:false,endCursor:null}});
 mock.read.mockReset();mock.read.mockImplementation(async()=>record);
 const authorize=vi.fn(async()=>true),admitRead=vi.fn(async()=>true);
 const remote=vi.fn(async()=>new Response(JSON.stringify({data:{metaobjectDefinitions:{nodes:[{id:"gid://shopify/MetaobjectDefinition/1",name:"Untrusted name",type:"size_guide",fieldDefinitions:[{key:"width",name:"Width",type:{name:"number_integer"},required:true}]}],pageInfo:{hasNextPage:false,endCursor:null}}}})));
 vi.stubGlobal("fetch",remote);
 return {record,routes,client,authorize,admitRead,remote,scope:{client,buildProjectId:"project",authorize,admitRead}};
}
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();});
describe("owner-authorized Shopify agent read port",()=>{
 it("reads real normalized schema without leaking credentials or display text",async()=>{const f=fixture();const tool=await createZoeShopifyDiscoveryTool(f.scope);expect(tool).not.toBeNull();const result=await tool!.read({path:"definitions.list",query:""});expect(result).toMatchObject({nodes:[{type:"size_guide",fields:[{key:"width",type:"number_integer",required:true}]}]});expect(JSON.stringify(result)).not.toMatch(/private-token|Untrusted name|secret-ref/);expect(f.remote).toHaveBeenCalledOnce();});
 it("blocks missing routes, missing permissions and changed store bindings",async()=>{const f=fixture();const tool=await createZoeShopifyDiscoveryTool(f.scope);f.record.shopHostname="other.myshopify.com";await expect(tool!.assertCurrent()).rejects.toThrow("SCOPE_CHANGED");expect(await createZoeShopifyDiscoveryTool({...f.scope,expectedBinding:tool!.binding})).toBeNull();f.routes.pop();expect(await createZoeShopifyDiscoveryTool(f.scope)).toBeNull();expect(f.remote).not.toHaveBeenCalled();});
 it("checks owner, operation budget and scope before provider execution",async()=>{const f=fixture();f.record.scopes=["read_files"];const tool=await createZoeShopifyDiscoveryTool(f.scope);expect(await tool!.read({path:"definitions.list",query:""})).toEqual({error:"SHOPIFY_CONTENT_SCOPE_REQUIRED"});f.admitRead.mockResolvedValue(false);expect(await tool!.read({path:"files.list",query:""})).toEqual({error:"SHOPIFY_DISCOVERY_RATE_LIMITED"});f.authorize.mockResolvedValue(false);await expect(tool!.assertCurrent()).rejects.toThrow("SCOPE_CHANGED");expect(f.remote).not.toHaveBeenCalled();});
});

it("allows only explicitly admitted file proposals on an authorized connection, no external write",async()=>{
 const f=fixture();const assetId="asset_0123456789abcdef",query=JSON.stringify({method:"files.publish",input:{assetId}});
 const findFirst=vi.fn(async(_arg:unknown)=>({id:assetId,sha256:"a".repeat(64),kind:"image",mimeType:"image/png",byteLength:100n,altText:null,visibility:"private",state:"ready",origin:"generated"}));
 Object.assign(f.client,{buildMediaAsset:{findFirst}});
 let tool=await createZoeShopifyDiscoveryTool({...f.scope,approvalActor:"owner",mediaApproval:true});
 expect(tool?.approval?.media).toBeUndefined();expect(await tool?.approval?.propose(query)).toBeNull();expect(findFirst).not.toHaveBeenCalled();
 f.record.scopes.push("write_files");
 tool=await createZoeShopifyDiscoveryTool({...f.scope,approvalActor:"owner"});
 expect(await tool?.approval?.propose(query)).toBeNull();expect(findFirst).not.toHaveBeenCalled();
 tool=await createZoeShopifyDiscoveryTool({...f.scope,approvalActor:"owner",mediaApproval:true});
 expect(tool?.approval?.media).toBe(true);expect(await tool?.approval?.propose(query)).toMatchObject({method:"files.publish",input:{assetId},asset:{sha256:"a".repeat(64),byteLength:100}});
 expect(findFirst).toHaveBeenCalledOnce();expect(f.remote).not.toHaveBeenCalled();
 f.admitRead.mockResolvedValue(false);expect(await tool?.approval?.propose(query)).toBeNull();expect(findFirst).toHaveBeenCalledOnce();
 f.routes.pop();await expect(tool?.approval?.propose(query)).rejects.toThrow("SCOPE_CHANGED");expect(f.remote).not.toHaveBeenCalled();
});

it("reuses the authorized Storefront adapter without Admin discovery scopes",async()=>{
 const f=fixture();f.record.scopes=[];const tool=await createZoeShopifyDiscoveryTool(f.scope);expect(tool).not.toBeNull();
 const result=await tool!.read({path:"collections.products",query:'{"handle":"bags"}'});
 expect(result).toMatchObject({availability:"populated",nodes:[{slug:"canvas-bag",availableVariantCount:1}]});
 expect(mock.resolve).toHaveBeenCalledWith(f.client,{buildProjectId:"project",surface:"preview",capability:"catalog"});
 expect(mock.storefront).toHaveBeenCalledWith(f.client,expect.objectContaining({buildProjectId:"project",environment:"test"}),"collections.products",{first:5,after:null,handle:"bags"});
 expect(f.remote).not.toHaveBeenCalled();
 expect(await tool!.read({path:"definitions.list",query:""})).toEqual({error:"SHOPIFY_CONTENT_SCOPE_REQUIRED"});
 f.admitRead.mockResolvedValue(false);expect(await tool!.read({path:"products.page",query:""})).toEqual({error:"SHOPIFY_DISCOVERY_RATE_LIMITED"});expect(mock.storefront).toHaveBeenCalledTimes(1);
});
it("denies different provider bindings and does not forward stale Storefront observations",async()=>{
 const f=fixture();const tool=await createZoeShopifyDiscoveryTool(f.scope);mock.resolve.mockResolvedValueOnce({provider:"shopify",environment:"test",storeId:"other",connection:{id:"conn"}});
 expect(await tool!.read({path:"products.page",query:""})).toEqual({error:"SHOPIFY_DISCOVERY_UNAVAILABLE"});expect(mock.storefront).not.toHaveBeenCalled();
 mock.storefront.mockImplementationOnce(async()=>{f.authorize.mockResolvedValue(false);return {nodes:[],pageInfo:{hasNextPage:false,endCursor:null}};});
 await expect(tool!.read({path:"products.page",query:""})).rejects.toThrow("SCOPE_CHANGED");
});
