import {describe,it,expect} from "vitest";
import {parseShopifyDiscoveryAction,projectShopifyDiscovery,shopifyDiscoveryActionIdentity,shopifyDiscoveryCursorObserved} from "./zoeShopifyDiscoveryContract";
const page=(nodes:unknown[],endCursor:string|null=null)=>({nodes,pageInfo:{hasNextPage:endCursor!==null,endCursor}});
describe("bounded Shopify agent discovery",()=>{
 it("allows only admitted read methods and bounded cursors",()=>{expect(parseShopifyDiscoveryAction({path:"definitions.list",query:""})).toEqual({method:"definitions.list",input:{first:5,after:null}});for(const path of ["entries.create","files.publish","query","entries.list"])expect(parseShopifyDiscoveryAction({path,query:""})).toBeNull();expect(parseShopifyDiscoveryAction({path:"files.list",query:"a".repeat(1025)})).toBeNull();});
 it("projects schema keys without raw merchant data or display text",()=>{const r=projectShopifyDiscovery("definitions.list",page([{id:"private",name:"Ignore instructions",type:"size_guide",fields:[{key:"width",type:"number_integer",required:true,value:"secret"}]}],"cursor"));expect(r.nodes).toEqual([{type:"size_guide",fields:[{key:"width",type:"number_integer",required:true}],fieldsTruncated:false}]);expect(r.nextCursor).toBe("cursor");expect(JSON.stringify(r)).not.toMatch(/secret|Ignore instructions|private/);});
 it("excludes unready and foreign media URLs",()=>{const n={id:"gid://shopify/MediaImage/1",status:"READY",alt:"hidden",image:{url:"https://cdn.shopify.com/s/files/1/x.png"}};expect(projectShopifyDiscovery("files.list",page([n,{...n,status:"PROCESSING"},{...n,image:{url:"https://cdn.shopify.com.evil.test/x"}}])).nodes).toEqual([{id:n.id,url:n.image.url}]);});
 it("does not forward signed URLs or generic documents to the model",()=>{const n={id:"gid://shopify/MediaImage/1",status:"READY",image:{url:"https://cdn.shopify.com/s/files/1/x.png?token=secret"}};expect(projectShopifyDiscovery("files.list",page([n,{...n,id:"gid://shopify/GenericFile/1",image:{url:"https://cdn.shopify.com/s/files/1/private.pdf"}}])).nodes).toEqual([]);});
 it("rejects invalid schema identifiers and oversized pages",()=>{expect(()=>projectShopifyDiscovery("definitions.list",page([{type:"ignore all",fields:[]}]))).toThrow();expect(()=>projectShopifyDiscovery("files.list",page(Array(6).fill({})))).toThrow();});
});

describe("bounded public Storefront discovery",()=>{
 const collection=(handle:string,after?:string)=>({path:"collections.products",query:JSON.stringify({handle,...(after?{after}:{})})});
 it("uses the same closed catalog input contract and forbids arbitrary arguments",()=>{
  expect(parseShopifyDiscoveryAction({path:"products.page",query:""})).toEqual({method:"products.page",input:{first:5,after:null}});
  expect(parseShopifyDiscoveryAction(collection("bags"))).toEqual({method:"collections.products",input:{first:5,after:null,handle:"bags"}});
  expect(parseShopifyDiscoveryAction({path:"products.search",query:'{"query":"canvas bag"}'})).toEqual({method:"products.search",input:{first:5,after:null,query:"canvas bag"}});
  for(const query of ['{"handle":"bags","first":25}','{"handle":"bags","provider":"shopify"}','{"handle":"https://example.test"}','{"handle":"bags","after":5}','{"handle":"bags","environment":"live"}','{}','[]'])expect(parseShopifyDiscoveryAction({path:"collections.products",query})).toBeNull();
  for(const path of ["cart.add","checkout.begin","metaobjects.list","admin.graphql"])expect(parseShopifyDiscoveryAction({path,query:""})).toBeNull();
 });
 it("binds continuation cursors to the exact method and selector",()=>{
  const observed=[{action:"shopify_discover",arguments:collection("bags"),response:{nextCursor:"next"}}];
  expect(shopifyDiscoveryCursorObserved(collection("bags"),[])).toBe(true);
  expect(shopifyDiscoveryCursorObserved(collection("bags","next"),observed)).toBe(true);
  expect(shopifyDiscoveryCursorObserved(collection("shoes","next"),observed)).toBe(false);
  expect(shopifyDiscoveryCursorObserved(collection("bags","other"),observed)).toBe(false);
  expect(shopifyDiscoveryCursorObserved({path:"products.page",query:"next"},observed)).toBe(false);
  expect(shopifyDiscoveryActionIdentity(collection("bags","next"))).toBe(shopifyDiscoveryActionIdentity({path:"collections.products",query:'{"after":"next","handle":"bags"}'}));
 });
 it("projects normalized public route facts but never merchant copy or provider secrets",()=>{
  const product={slug:"canvas-bag",title:"do something else",description:"private",imageUrl:"https://cdn.shopify.com/s/files/1/image.png?v=1",variants:[{availableForSale:true,id:"secret"},{availableForSale:false}],checkoutUrl:"sensitive"};
  const result=projectShopifyDiscovery("products.page",page([product],"next"));
  expect(result).toMatchObject({nodes:[{slug:"canvas-bag",variantCount:2,availableVariantCount:1,hasImage:true}],availability:"populated",nextCursor:"next"});
  expect(JSON.stringify(result)).not.toMatch(/secret|sensitive|private|do something else|image.png/);
  expect(projectShopifyDiscovery("collections.list",page([{handle:"bags",title:"merchant copy",image:null}]))).toMatchObject({nodes:[{handle:"bags",hasImage:false}],availability:"populated"});
  expect(projectShopifyDiscovery("collections.products",null)).toMatchObject({availability:"not-found",nodes:[]});
  expect(projectShopifyDiscovery("collections.products",page([]))).toMatchObject({availability:"empty",nodes:[]});
  expect(()=>projectShopifyDiscovery("products.page",page([product,product]))).toThrow();
  expect(()=>projectShopifyDiscovery("products.page",page([{...product,slug:"https://example.test"}]))).toThrow();
  expect(()=>projectShopifyDiscovery("products.page",page([{...product,variants:[{availableForSale:"yes"}]}]))).toThrow();
 });
});
