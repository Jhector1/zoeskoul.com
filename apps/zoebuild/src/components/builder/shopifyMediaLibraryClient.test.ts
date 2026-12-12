import {describe,it,expect} from "vitest";
import {readShopifyLibraryPage,shopifyCdnUrl} from "./shopifyMediaLibraryClient";
const url="https://cdn.shopify.com/s/files/1/image.png?v=1";
const row={id:"gid://shopify/MediaImage/1",kind:"MediaImage",status:"READY",alt:null,image:{url},url:null,sources:[]};
const page=(node:unknown)=>({ok:true,result:{nodes:[node],pageInfo:{hasNextPage:false,endCursor:null}}});
describe("Shopify Files browser",()=>{
 it("only exposes ready CDN URLs",()=>{expect(readShopifyLibraryPage(page(row)).items[0]?.url).toBe(url);expect(readShopifyLibraryPage(page({...row,status:"PROCESSING"})).items[0]?.url).toBe(null);});
 it("rejects unsafe URL origins and userinfo",()=>{for(const raw of ["https://cdn.shopify.com.evil.test/x","http://cdn.shopify.com/x","https://user@cdn.shopify.com/x","javascript:alert(1)"])expect(shopifyCdnUrl(raw)).toBe(null);});
 it("validates store file identifiers and pagination",()=>{expect(()=>readShopifyLibraryPage(page({...row,id:"private-ref"}))).toThrow();expect(()=>readShopifyLibraryPage({ok:true,result:{nodes:[row],pageInfo:{hasNextPage:true,endCursor:null}}})).toThrow();});
});
