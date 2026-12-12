import {describe,it,expect} from "vitest";
import {parseNativePreviewCommerce,NATIVE_COMMERCE_METHODS,isNativeCommerceRead,isNativeProductRead,requiresNativeCommerceBuyer} from "./nativePreviewCommerceContract";
import {SHOPIFY_PREVIEW_CAPABILITIES,shopifyPreviewRouted} from "./shopifyPreviewRouting";
describe("native preview commerce contract",()=>{
 it("accepts only the seven scoped operations",()=>{
  for(const [method,input] of [["products.list",{first:25}],["products.get",{slug:"shirt"}],["cart.get",{cartId:"opaque"}],["cart.add",{merchandiseId:"variant",quantity:1}],["cart.update",{cartId:"opaque",merchandiseId:"variant",quantity:2}],["cart.remove",{cartId:"opaque",merchandiseId:"variant"}],["checkout.begin",{cartId:"opaque"}]] as const)expect(parseNativePreviewCommerce({method,input})).toEqual({method,input});
 });
 it("rejects injection, unsafe quantity, ambiguous product, forged checkout and arbitrary method",()=>{
  for(const value of [null,{method:"products.list",input:{first:26}},{method:"products.list",input:{provider:"shopify"}},{method:"products.list",input:{environment:"live"}},{method:"products.get",input:{id:"a",slug:"b"}},{method:"cart.add",input:{merchandiseId:"a",quantity:0}},{method:"cart.add",input:{merchandiseId:"a",quantity:1,buyerIp:"127.0.0.1"}},{method:"checkout.begin",input:{cartId:"a",url:"https://evil.test"}},{method:"admin.graphql",input:{}},{method:"products.list",input:{},projectId:"other"}])expect(parseNativePreviewCommerce(value)).toBeNull();
 });
 it("requires all six exact connected test routes and never counts live routes",()=>{
  const routes=SHOPIFY_PREVIEW_CAPABILITIES.map(capability=>({capability,provider:"shopify",environment:"test",connected:true}));
  expect(shopifyPreviewRouted(routes)).toBe(true);expect(shopifyPreviewRouted(routes.slice(1))).toBe(false);
  expect(shopifyPreviewRouted([...routes,routes[0]!])).toBe(false);expect(shopifyPreviewRouted(routes.map(r=>({...r,environment:"live"})))).toBe(false);
  expect(shopifyPreviewRouted(routes.map(r=>r.capability==="payments"?{...r,provider:"stripe"}:r))).toBe(false);
 });
});

it("uses one method classification for read-only candidate and signed buyer ingress",()=>{
 const buyers=["cart.get","cart.add","cart.update","cart.remove","checkout.begin"];
 for(const method of NATIVE_COMMERCE_METHODS){expect(requiresNativeCommerceBuyer(method)).toBe(buyers.includes(method));expect(isNativeCommerceRead(method)).toBe(!buyers.includes(method));}
 for(const method of ["products.list","products.get","products.page","products.search","collections.products"])expect(isNativeProductRead(method)).toBe(true);
 for(const method of ["collections.list","metaobjects.list","files.list","cart.add","checkout.begin","admin.graphql"])expect(isNativeProductRead(method)).toBe(false);
});
