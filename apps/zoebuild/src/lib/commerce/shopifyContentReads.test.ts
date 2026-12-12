import {describe,it,expect,vi,afterEach} from "vitest";
import {parseNativePreviewCommerce} from "./nativePreviewCommerceContract";
import {readShopifyStorefrontContent,readShopifyAdminDiscovery} from "./shopifyContentReads";
import {discoverShopifyOwnerContent} from "./shopifyOwnerContent";
vi.mock("server-only",()=>({}));
import {sharedShopifyTestFixture} from "./sharedShopifyTestFixture";
afterEach(()=>vi.unstubAllEnvs());
const page=(nodes:unknown[])=>({nodes,pageInfo:{hasNextPage:false,endCursor:null}});
const meta={id:"gid://shopify/Metaobject/1",handle:"intro",type:"banner",fields:[{key:"image",type:"file_reference",value:"gid://shopify/MediaImage/1",reference:{__typename:"MediaImage",image:{url:"https://cdn.shopify.com/file.png",altText:"Cover"}}}]};
const files={files:page([{__typename:"GenericFile",id:"gid://shopify/GenericFile/1",fileStatus:"READY",alt:null,url:"https://cdn.shopify.com/file.pdf"}])};
const response=()=>new Response(JSON.stringify({data:files}));
function ownerFixture(){
 const f=sharedShopifyTestFixture({projectId:"project",storeId:"store",connectionId:"connection",hostname:"shop.myshopify.com",scopes:["read_files"],accessToken:"private-admin-token"});
 const fetchImpl=vi.fn(async(_url:unknown,_init:unknown)=>response());
 const input={buildProjectId:"project",storeId:"store",secretStore:{read:vi.fn()} as never,method:"files.list" as const,input:{},fetchImpl:fetchImpl as typeof fetch};
 return {...f,client:f.client as never,input,fetchImpl};
}
describe("Shopify content read boundary",()=>{
 it("allows fixed public read commands but never Admin discovery",()=>{expect(parseNativePreviewCommerce({method:"metaobjects.list",input:{type:"banner",first:20}})).not.toBeNull();for(const v of [{method:"files.list",input:{}},{method:"entries.list",input:{type:"banner"}},{method:"metaobjects.list",input:{type:"banner",query:"mutation"}},{method:"metaobjects.list",input:{type:"banner",first:21}},{method:"pages.list",input:{after:"x".repeat(1025)}},{method:"metafields.get",input:{id:"gid://shopify/Customer/1",namespace:"x",key:"y"}}])expect(parseNativePreviewCommerce(v)).toBeNull();});
 it("reads Storefront-visible metaobject and image reference",async()=>{const execute=vi.fn(async()=>({metaobjects:page([meta])}));const result=await readShopifyStorefrontContent({execute} as never,"metaobjects.list",{type:"banner"});expect(result).toMatchObject({nodes:[{fields:[{reference:{image:{url:"https://cdn.shopify.com/file.png"}}}]}]});expect(execute.mock.calls).toHaveLength(1);});
 it("validates malformed remote pagination and reference URL",async()=>{const execute=vi.fn(async()=>({metaobjects:{nodes:[],pageInfo:{hasNextPage:true,endCursor:null}}}));await expect(readShopifyStorefrontContent({execute} as never,"metaobjects.list",{type:"banner"})).rejects.toThrow();const invalid=structuredClone(meta);invalid.fields[0]!.reference.image.url="javascript:alert(1)";await expect(readShopifyStorefrontContent({execute:async()=>({metaobjects:page([invalid])})} as never,"metaobjects.list",{type:"banner"})).rejects.toThrow();});
 it("uses exact read_files scope and normalizes files",async()=>{const execute=vi.fn(async()=>files);const result=await readShopifyAdminDiscovery(execute,"files.list",{});expect(result).toMatchObject({nodes:[{url:"https://cdn.shopify.com/file.pdf",status:"READY"}]});expect(execute).toHaveBeenCalledWith(expect.stringContaining("query ZoeFiles"),{first:10,after:null},"read_files");});
 it("uses shared project-bound Admin token only at exact shop endpoint",async()=>{const f=ownerFixture();const result=await discoverShopifyOwnerContent(f.client,f.input);expect(JSON.stringify(result)).not.toContain(f.record.accessToken);expect(f.fetchImpl).toHaveBeenCalledWith("https://shop.myshopify.com/admin/api/2026-10/graphql.json",expect.objectContaining({redirect:"error",headers:expect.objectContaining({"X-Shopify-Access-Token":f.record.accessToken})}));expect(f.findUnique).toHaveBeenCalledTimes(3);});
 it("denies missing scope and foreign project before contacting Shopify",async()=>{const f=ownerFixture();f.record.scopes=[];await expect(discoverShopifyOwnerContent(f.client,f.input)).rejects.toThrow("SHOPIFY_CONTENT_SCOPE_REQUIRED");f.record.scopes=["read_files"];f.record.buildProjectId="other";await expect(discoverShopifyOwnerContent(f.client,f.input)).rejects.toThrow();expect(f.fetchImpl).not.toHaveBeenCalled();});
 it("discards Admin result on midflight revocation",async()=>{const f=ownerFixture();f.fetchImpl.mockImplementationOnce(async()=>{f.connection.status="disconnected";return response();});await expect(discoverShopifyOwnerContent(f.client,f.input)).rejects.toThrow();expect(f.fetchImpl).toHaveBeenCalledTimes(1);});
});

it("admits the new bounded catalog operations through the existing native protocol",()=>{
 for(const value of [{method:"products.page",input:{first:25,after:"cursor"}},{method:"products.search",input:{query:"shirt"}},{method:"collections.products",input:{handle:"shirts"}}])expect(parseNativePreviewCommerce(value)).not.toBeNull();
 for(const value of [{method:"products.page",input:{first:26}},{method:"products.search",input:{query:"shirt",graphql:"mutation"}},{method:"collections.products",input:{handle:"shirts",shop:"other"}}])expect(parseNativePreviewCommerce(value)).toBeNull();
});
